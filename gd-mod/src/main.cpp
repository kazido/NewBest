// Local test mod for New Best. Not for publishing (Geode does not accept AI-written mods).
// Appends JSON lines to %LOCALAPPDATA%\NewBest\gd-attempts.jsonl:
//   {"type":"attempt", ...}  one per finished attempt
//   {"type":"capture", ...}  the attempt the player asked to clip (Capture button)
//   {"type":"beaten", ...}   the icon kit a level was just beaten with
//   {"type":"mark", ...}     a level put on or off a list from its page
//   {"type":"card", ...}     a card asked for
// Attempts and captures carry "samples": [[ms since start_ms, percent], ...], how far the attempt
// was at each moment, about four a second. A gap over half a second (usually) means
// the game was paused (lag can do it too). Left empty in platformer levels.
// Reads gd-status.json from the same folder, which New Best rewrites every
// second: whether a capture would work, and what it has to say. player.cpp
// saves the player card and icon kits, ingame.cpp is what shows in the game.
#include "shared.hpp"

std::filesystem::path sharedDir() {
    static auto const dir = [] {
        wchar_t* value = nullptr;
        size_t len = 0;
        _wdupenv_s(&value, &len, L"LOCALAPPDATA");
        auto base = std::filesystem::path(value ? value : L".");
        free(value);
        std::error_code ec;
        std::filesystem::create_directories(base / "NewBest", ec);
        return base / "NewBest";
    }();
    return dir;
}
#include <Geode/Geode.hpp>
#include <Geode/modify/PlayLayer.hpp>
#include <Geode/modify/PauseLayer.hpp>
#include <Geode/modify/EndLevelLayer.hpp>
#include <Geode/ui/OverlayManager.hpp>
#include <atomic>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <mutex>
#include <fstream>
#include <map>
#include <optional>
#include <thread>
#include <utility>
#include <vector>

using namespace geode::prelude;

// An attempt shorter than this when the pause menu opens counts as an accidental
// new start, so Capture takes the attempt before it.
constexpr int64_t SHORT_ATTEMPT_MS = 3000;
// Playtime is written this often, so little is lost if the game dies.
constexpr int64_t PLAYED_EVERY_MS = 60000;
constexpr int64_t MAX_TICK_MS = 1000;

int64_t nowMs() {
    using namespace std::chrono;
    return duration_cast<milliseconds>(system_clock::now().time_since_epoch()).count();
}

// The difficulty as the game shows it: "Insane", "Extreme Demon", "Unrated Hard", ...
std::string difficultyName(GJGameLevel* level) {
    if (level->m_demon.value() > 0) {
        switch (level->m_demonDifficulty) {
            case 3: return "Easy Demon";
            case 4: return "Medium Demon";
            case 5: return "Insane Demon";
            case 6: return "Extreme Demon";
            default: return "Hard Demon";
        }
    }
    if (level->m_autoLevel) return "Auto";
    switch (level->m_stars.value()) {
        case 0: break;
        case 1: return "Auto";
        case 2: return "Easy";
        case 3: return "Normal";
        case 4: case 5: return "Hard";
        case 6: case 7: return "Harder";
        default: return "Insane";
    }
    // Unrated: the players' vote, like the face the game shows.
    static char const* voted[] = {"Unrated", "Unrated Easy", "Unrated Normal", "Unrated Hard", "Unrated Harder", "Unrated Insane"};
    int avg = level->getAverageDifficulty();
    return voted[(avg >= 0 && avg <= 5) ? avg : 0];
}

// Lines are written to the log by their own thread, so a slow disk never costs a
// frame. One thread, so they stay in order.
struct LogQueue {
    std::mutex mutex;
    std::condition_variable added;
    std::string waiting;
};

static void writeLog(LogQueue* queue) {
    auto dir = sharedDir();
    while (true) {
        std::string lines;
        {
            std::unique_lock lock(queue->mutex);
            queue->added.wait(lock, [queue] { return !queue->waiting.empty(); });
            lines.swap(queue->waiting);
        }
        std::error_code ec;
        std::filesystem::create_directories(dir, ec);
        std::ofstream out(dir / "gd-attempts.jsonl", std::ios::app);
        out << lines;
    }
}

void appendLine(matjson::Value const& line) {
    // Never freed: the writer is still waiting on it when the game exits.
    static LogQueue* queue = [] {
        auto made = new LogQueue();
        std::thread(writeLog, made).detach();
        return made;
    }();
    auto text = line.dump(matjson::NO_INDENTATION) + "\n";
    {
        std::lock_guard lock(queue->mutex);
        queue->waiting += text;
    }
    queue->added.notify_one();
}

matjson::Value levelLine(char const* type, GJGameLevel* level) {
    return matjson::makeObject({
        {"type", type},
        {"level_id", level->m_levelID.value()},
        {"level_name", level->m_levelName},
        {"creator", level->m_creatorName},
        {"stars", level->m_stars.value()},
        {"length", level->m_levelLength},
        {"difficulty", difficultyName(level)},
    });
}

std::optional<Beaten> g_beaten;

Session& sessionFor(GJGameLevel* level) {
    static std::map<std::string, Session> sessions;
    // Levels made on this PC all have ID 0.
    auto id = level->m_levelID.value();
    return sessions[id > 0 ? std::to_string(id) : std::string(level->m_levelName)];
}

// How often an attempt's progress is noted.
constexpr int64_t SAMPLE_EVERY_MS = 250;

// Where an attempt was, so long after it started.
struct Sample {
    int64_t ms;
    float percent;
};

static matjson::Value sampleJson(Sample sample) {
    auto pair = matjson::Value::array();
    pair.push(sample.ms);
    pair.push(std::round(sample.percent * 100.0) / 100.0);
    return pair;
}

// Written by the status thread, read by the game thread.
static std::atomic<ClipStatus> g_status = ClipStatus::Closed;
static std::atomic<int64_t> g_cardStamp = 0;
static std::atomic<bool> g_tour = false;
static std::mutex g_inboxMutex;
static Inbox g_inbox;

// A status older than this means New Best is closed.
constexpr int64_t STATUS_STALE_MS = 4000;
// What it said longer ago than this is old news when the game starts.
constexpr int64_t NEWS_STALE_MS = 20000;

ClipStatus clipStatus() {
    return g_status;
}

int64_t cardStamp() {
    return g_cardStamp;
}

bool tourWanted() {
    return g_tour && clipStatus() != ClipStatus::Closed;
}

Inbox takeInbox() {
    std::lock_guard lock(g_inboxMutex);
    return std::exchange(g_inbox, {});
}

// Puts what the status says that hasn't been seen yet in the inbox.
static void readNews(matjson::Value const& status) {
    static int64_t saved = 0, note = 0, equip = 0;
    auto fresh = [&](char const* key, int64_t& seen) {
        if (!status.contains(key)) return false;
        auto id = status[key]["id"].asInt().unwrapOr(0);
        if (id <= seen) return false;
        seen = id;
        return nowMs() - id < NEWS_STALE_MS;
    };
    std::lock_guard lock(g_inboxMutex);
    for (auto [key, seen] : {std::pair{"saved", &saved}, std::pair{"note", &note}}) {
        if (!fresh(key, *seen)) continue;
        if (auto text = status[key]["text"].asString()) g_inbox.messages.push_back(text.unwrap());
    }
    if (fresh("equip", equip)) g_inbox.equip = status["equip"]["kit"];
    if (status.contains("card")) g_cardStamp = status["card"]["id"].asInt().unwrapOr(0);
}

// Reads the status off the game thread, so a slow disk never costs a frame.
static void watchStatus() {
    auto path = sharedDir() / "gd-status.json";
    int64_t seenAt = 0;
    bool ready = false;
    while (true) {
        std::ifstream in(path);
        std::string text{std::istreambuf_iterator<char>(in), std::istreambuf_iterator<char>()};
        // A half-written file doesn't parse; the last good read stands.
        if (auto parsed = matjson::parse(text)) {
            auto value = parsed.unwrap();
            seenAt = value["at_ms"].asInt().unwrapOr(0);
            ready = value["ready"].asBool().unwrapOr(false);
            g_tour = value["tour"].asBool().unwrapOr(false);
            readNews(value);
        } else if (!in.is_open()) {
            seenAt = 0;
        }
        bool alive = nowMs() - seenAt < STATUS_STALE_MS;
        g_status = !alive ? ClipStatus::Closed : ready ? ClipStatus::Ready : ClipStatus::NotRecording;
        std::this_thread::sleep_for(std::chrono::milliseconds(500));
    }
}

// A faint line of text in the top right corner, on every screen. Kept to the very
// top edge, above the game's own corner buttons and counters.
class StatusIndicator : public CCNode {
    static constexpr float WIDTH = 110.f, HEIGHT = 7.f;

    CCLabelBMFont* m_label = nullptr;
    std::optional<ClipStatus> m_shown;

    bool init() override {
        if (!CCNode::init()) return false;
        this->setContentSize({WIDTH, HEIGHT});
        this->setAnchorPoint({1.f, 1.f});
        m_label = CCLabelBMFont::create("", "bigFont.fnt");
        m_label->setScale(.2f);
        m_label->setAnchorPoint({1.f, .5f});
        m_label->setPosition({WIDTH, HEIGHT / 2.f});
        this->addChild(m_label);
        this->schedule(schedule_selector(StatusIndicator::refresh), .25f);
        this->refresh(0.f);
        return true;
    }

    void refresh(float) {
        auto status = g_status.load();
        auto play = PlayLayer::get();
        // Not while playing. A death counts as playing, or it would blink.
        bool inMenus = !play || play->m_isPaused || play->m_hasCompletedLevel;
        this->setVisible(inMenus && Mod::get()->getSettingValue<bool>("show-status"));
        if (m_shown == status) return;
        m_shown = status;

        bool ready = status == ClipStatus::Ready;
        m_label->setString(
            ready ? "Clipping ready"
            : status == ClipStatus::Closed ? "Not clipping: New Best closed"
            : "Not clipping: not recording");
        // Stronger when something is wrong.
        m_label->setColor(ready ? ccColor3B{255, 255, 255} : ccColor3B{255, 120, 100});
        m_label->setOpacity(ready ? 128 : 215);
    }

public:
    static StatusIndicator* create() {
        auto node = new StatusIndicator();
        if (node->init()) {
            node->autorelease();
            return node;
        }
        delete node;
        return nullptr;
    }
};

$on_mod(Loaded) {
    std::thread(watchStatus).detach();
}

static void addIndicator() {
    auto overlay = OverlayManager::get();
    if (overlay->getChildByID("newbest-status"_spr)) return;
    auto indicator = StatusIndicator::create();
    indicator->setID("newbest-status"_spr);
    indicator->setLayoutOptions(AnchorLayoutOptions::create()->setAnchor(Anchor::TopRight)->setOffset({-2.f, -1.f}));
    overlay->addChild(indicator);
    overlay->updateLayout();
}

$on_game(Loaded) {
    addIndicator();
}

// A texture reload empties the overlay, and "Loaded" only fires once.
$on_game(TexturesLoaded) {
    addIndicator();
}

static std::optional<matjson::Value> g_lastAttempt; // last finished attempt
static int64_t g_pauseOpenedMs = 0;

class $modify(LoggedPlayLayer, PlayLayer) {
    struct Fields {
        int64_t start = 0;
        int startPercent = 0;
        int bestAtStart = 0;
        bool open = false;
        // What the attempt ever was: all can be switched off before it ends.
        bool startPos = false;
        bool practice = false;
        bool noclip = false;
        std::vector<Sample> samples;
        // Time in the level not yet written, and when it was last counted.
        int64_t unsentMs = 0;
        int64_t tickedMs = 0;
    };

    // Counts time actually playing: no updates run while paused, and the gap
    // that leaves (like a freeze or a hidden window) is not counted.
    void countPlaytime() {
        auto f = m_fields.self();
        auto now = nowMs();
        if (f->tickedMs && now - f->tickedMs < MAX_TICK_MS) {
            f->unsentMs += now - f->tickedMs;
            if (m_level) sessionFor(m_level).playedMs += now - f->tickedMs;
        }
        f->tickedMs = now;
        if (f->unsentMs >= PLAYED_EVERY_MS) this->writePlaytime();
    }

    void writePlaytime() {
        auto f = m_fields.self();
        if (!m_level || f->unsentMs <= 0) return;
        appendLine(matjson::makeObject({
            {"type", "played"},
            {"level_id", m_level->m_levelID.value()},
            {"level_name", m_level->m_levelName},
            {"creator", m_level->m_creatorName},
            {"ms", f->unsentMs},
            {"attempts", m_level->m_attempts.value()},
            {"at_ms", nowMs()},
        }));
        f->unsentMs = 0;
    }

    void takeSample() {
        auto f = m_fields.self();
        if (!f->open || !m_level || m_level->isPlatformer()) return;
        auto ms = nowMs() - f->start;
        if (!f->samples.empty() && ms - f->samples.back().ms < SAMPLE_EVERY_MS) return;
        f->samples.push_back({ms, this->getCurrentPercent()});
    }

    void postUpdate(float dt) {
        PlayLayer::postUpdate(dt);
        this->takeSample();
        this->countPlaytime();
        this->noteReached(this->getCurrentPercentInt());
    }

    // The session's bests, the attempt in progress included.
    void noteReached(int percent) {
        auto f = m_fields.self();
        if (!f->open || !this->counts()) return;
        // A start position at 0% still isn't a run from the start.
        bool startPos = this->fromStartPos();
        sessionFor(m_level).reached(startPos ? std::max(1, f->startPercent) : f->startPercent, percent);
    }

    matjson::Value describe(char const* result, int endPercent, int64_t endMs) {
        auto f = m_fields.self();
        bool practice = f->practice || m_isPracticeMode;
        bool startPos = this->fromStartPos();
        auto samples = matjson::Value::array();
        for (auto sample : f->samples) samples.push(sampleJson(sample));
        // Where it ended, whenever the last sample was.
        if (!f->samples.empty()) {
            float percent = endPercent >= 100 ? 100.f : this->getCurrentPercent();
            samples.push(sampleJson({endMs - f->start, percent}));
        }
        return matjson::makeObject({
            {"samples", samples},
            {"start_ms", f->start},
            {"end_ms", endMs},
            {"level_id", m_level->m_levelID.value()},
            {"level_name", m_level->m_levelName},
            {"creator", m_level->m_creatorName},
            {"stars", m_level->m_stars.value()},
            {"length", m_level->m_levelLength},
            {"difficulty", difficultyName(m_level)},
            {"attempt", m_attempts},
            {"practice", practice},
            {"start_pos", startPos},
            {"noclip", f->noclip},
            {"start_percent", f->startPercent},
            {"end_percent", endPercent},
            {"best_before", f->bestAtStart},
            {"result", result},
            {"new_best", !practice && !startPos && endPercent > f->bestAtStart},
        });
    }

    bool fromStartPos() {
        return m_fields->startPos || m_startPosObject != nullptr || m_isTestMode;
    }

    // Whether this attempt can be a best: not practice, noclip or a platformer.
    bool counts() {
        auto f = m_fields.self();
        return m_level && !f->practice && !m_isPracticeMode && !f->noclip && !m_level->isPlatformer();
    }

    // A completion of the real level, start to end.
    bool isCompletion() {
        auto f = m_fields.self();
        return f->open && m_level && m_level->m_levelID.value() > 0 && !f->practice && !m_isPracticeMode && !f->noclip
            && !this->fromStartPos() && f->startPercent == 0;
    }

    void noteCompletion() {
        auto f = m_fields.self();
        auto kit = currentKit();
        auto line = levelLine("beaten", m_level);
        line["kit"] = kit;
        line["at_ms"] = nowMs();
        appendLine(line);
        auto const& session = sessionFor(m_level);
        auto info = savedInfo(m_level->m_levelID.value());
        g_beaten = Beaten{
            m_level->m_levelID.value(),
            m_level->m_levelName,
            m_level->m_creatorName,
            difficultyName(m_level),
            std::max<int>(m_level->m_attempts.value(), info["attempts"].asInt().unwrapOr(0)),
            // What New Best has, plus what it hasn't been told yet.
            std::max<int64_t>(info["played_ms"].asInt().unwrapOr(0) + f->unsentMs, session.playedMs),
            kit,
        };
    }

    void writeAttempt(char const* result, int endPercent) {
        auto f = m_fields.self();
        if (!f->open || !m_level) return;
        this->noteReached(endPercent);
        f->open = false;
        auto line = describe(result, endPercent, nowMs());
        g_lastAttempt = line;
        line["type"] = "attempt";
        appendLine(line);
    }

    // Ends the attempt for a jump to or from a start position. A run from 0 is
    // dropped rather than logged: it didn't die, so it is no death and no new best.
    // So is one that got nowhere, passed through on the way to another.
    void leave() {
        auto f = m_fields.self();
        if (!f->open) return;
        if (this->fromStartPos() || f->startPercent > 0) {
            int percent = this->getCurrentPercentInt();
            if (percent > f->startPercent) writeAttempt("restart", percent);
            else f->open = false;
        }
        else {
            f->open = false;
            // Or Capture would take the run before this one for it.
            g_lastAttempt.reset();
        }
    }

    // The attempt Capture should clip: the one in progress, unless it only just
    // started when the pause menu opened, then the one before it.
    std::optional<matjson::Value> attemptToCapture() {
        auto f = m_fields.self();
        if (!f->open || !m_level) return g_lastAttempt;
        int64_t pausedAt = g_pauseOpenedMs ? g_pauseOpenedMs : nowMs();
        if (pausedAt - f->start < SHORT_ATTEMPT_MS && g_lastAttempt) return g_lastAttempt;
        return describe("in_progress", this->getCurrentPercentInt(), pausedAt);
    }

    bool init(GJGameLevel* level, bool dontCreateObjects) {
        g_lastAttempt.reset();
        if (!PlayLayer::init(level, dontCreateObjects)) return false;
        // Lets New Best link clips saved with its own hotkey to this level.
        appendLine(levelLine("level_enter", m_level));
        return true;
    }

    void resetLevel() {
        // A restart without dying (e.g. pressing R) ends the open attempt.
        if (m_fields->open) writeAttempt("restart", this->getCurrentPercentInt());
        PlayLayer::resetLevel();
        auto f = m_fields.self();
        f->start = nowMs();
        f->startPercent = this->getCurrentPercentInt();
        f->bestAtStart = m_level ? m_level->m_normalPercent.value() : 0;
        f->practice = m_isPracticeMode;
        f->startPos = m_startPosObject != nullptr || m_isTestMode;
        f->noclip = false;
        f->open = true;
        f->samples.clear();
        if (m_level) sessionFor(m_level).attempts++;
        g_beaten.reset();
        this->takeSample();
    }

    // Switching practice off restarts the level with it already off.
    void togglePracticeMode(bool practiceMode) {
        if (practiceMode || m_isPracticeMode) m_fields->practice = true;
        PlayLayer::togglePracticeMode(practiceMode);
    }

    // Ahead of other mods, so a noclip that swallows the death is still seen.
    static void onModify(auto& self) {
        (void)self.setHookPriorityPre("PlayLayer::destroyPlayer", Priority::First);
    }

    void destroyPlayer(PlayerObject* player, GameObject* object) {
        bool wasDead = m_player1 && m_player1->m_isDead;
        PlayLayer::destroyPlayer(player, object);
        if (object == m_anticheatSpike || wasDead) return;
        if (!m_player1) return;
        if (!m_player1->m_isDead) {
            // Hit something and lived: noclip. Not during the end animation.
            // Both icons are checked: in dual mode the second one can be the one that died.
            if (player && !player->m_isDead && m_fields->open && !m_levelEndAnimationStarted) m_fields->noclip = true;
            return;
        }
        writeAttempt("died", this->getCurrentPercentInt());
    }

    void levelComplete() {
        if (this->isCompletion()) this->noteCompletion();
        writeAttempt("completed", 100);
        PlayLayer::levelComplete();
    }

    void onQuit() {
        if (m_fields->open) writeAttempt("quit", this->getCurrentPercentInt());
        this->writePlaytime();
        appendLine(matjson::makeObject({{"type", "level_exit"}}));
        // A first completion can change the hardest beaten.
        savePlayerCard();
        PlayLayer::onQuit();
    }
};

void leaveAttempt() {
    if (auto play = PlayLayer::get()) static_cast<LoggedPlayLayer*>(play)->leave();
}

static void sendCapture() {
    auto status = g_status.load();
    if (status != ClipStatus::Ready) {
        auto why = status == ClipStatus::Closed ? "Not clipped: New Best isn't running" : "Not clipped: New Best isn't recording";
        Notification::create(why, NotificationIcon::Error)->show();
        return;
    }
    auto pl = static_cast<LoggedPlayLayer*>(PlayLayer::get());
    auto attempt = pl ? pl->attemptToCapture() : g_lastAttempt;
    if (!attempt) {
        Notification::create("No attempt to capture yet", NotificationIcon::Warning)->show();
        return;
    }
    auto line = *attempt;
    line["type"] = "capture";
    line["captured_ms"] = nowMs();
    appendLine(line);
    Notification::create("Sent to New Best", NotificationIcon::Success)->show();
}

static CCMenu* makeCaptureMenu(CCObject* target, SEL_MenuHandler handler, CCPoint pos) {
    auto sprite = ButtonSprite::create("Capture", "goldFont.fnt", "GJ_button_01.png", .8f);
    sprite->setScale(.7f);
    auto button = CCMenuItemSpriteExtra::create(sprite, target, handler);
    auto menu = CCMenu::create();
    menu->addChild(button);
    menu->setPosition(pos);
    menu->setID("newbest-capture-menu");
    return menu;
}

class $modify(CapturePauseLayer, PauseLayer) {
    void customSetup() {
        g_pauseOpenedMs = nowMs();
        PauseLayer::customSetup();
        auto size = CCDirector::get()->getWinSize();
        this->addChild(makeCaptureMenu(this, menu_selector(CapturePauseLayer::onCapture),
                                       {size.width - 55.f, 30.f}));
        handleTouchPriority(this);
    }

    void onCapture(CCObject*) { sendCapture(); }
};

class $modify(CaptureEndLevelLayer, EndLevelLayer) {
    void customSetup() {
        EndLevelLayer::customSetup();
        g_pauseOpenedMs = 0;
        auto size = CCDirector::get()->getWinSize();
        m_mainLayer->addChild(makeCaptureMenu(this, menu_selector(CaptureEndLevelLayer::onCapture),
                                              {size.width / 2.f, size.height / 2.f + 115.f}));
        handleTouchPriority(this);
    }

    void onCapture(CCObject*) { sendCapture(); }
};
