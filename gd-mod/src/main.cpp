// Local test mod for ClipDeck. Not for publishing (Geode does not accept AI-written mods).
// Appends JSON lines to %LOCALAPPDATA%\ClipDeck\gd-attempts.jsonl:
//   {"type":"attempt", ...}  one per finished attempt
//   {"type":"capture", ...}  the attempt the player asked to clip (Capture button)
// Reads gd-status.json from the same folder, which ClipDeck rewrites every
// second, to show whether a capture would work.
#include <Geode/Geode.hpp>
#include <Geode/modify/PlayLayer.hpp>
#include <Geode/modify/PauseLayer.hpp>
#include <Geode/modify/EndLevelLayer.hpp>
#include <Geode/ui/OverlayManager.hpp>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <optional>
#include <thread>

using namespace geode::prelude;

// An attempt shorter than this when the pause menu opens counts as an accidental
// new start, so Capture takes the attempt before it.
constexpr int64_t SHORT_ATTEMPT_MS = 3000;

static int64_t nowMs() {
    using namespace std::chrono;
    return duration_cast<milliseconds>(system_clock::now().time_since_epoch()).count();
}

// The difficulty as the game shows it: "Insane", "Extreme Demon", "Unrated Hard", ...
static std::string difficultyName(GJGameLevel* level) {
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

// The folder shared with ClipDeck.
static std::filesystem::path sharedDir() {
    wchar_t* base = nullptr;
    size_t len = 0;
    _wdupenv_s(&base, &len, L"LOCALAPPDATA");
    auto dir = std::filesystem::path(base ? base : L".") / "ClipDeck";
    free(base);
    return dir;
}

static void appendLine(matjson::Value const& line) {
    auto dir = sharedDir();
    std::error_code ec;
    std::filesystem::create_directories(dir, ec);
    std::ofstream out(dir / "gd-attempts.jsonl", std::ios::app);
    out << line.dump(matjson::NO_INDENTATION) << "\n";
}

enum class ClipStatus { Closed, NotRecording, Ready };

// Written by the status thread, read by the game thread.
static std::atomic<ClipStatus> g_status = ClipStatus::Closed;

// A status older than this means ClipDeck is closed.
constexpr int64_t STATUS_STALE_MS = 4000;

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
        } else if (!in.is_open()) {
            seenAt = 0;
        }
        bool alive = nowMs() - seenAt < STATUS_STALE_MS;
        g_status = !alive ? ClipStatus::Closed : ready ? ClipStatus::Ready : ClipStatus::NotRecording;
        std::this_thread::sleep_for(std::chrono::milliseconds(500));
    }
}

// The light and word in the top right corner, on every screen.
class StatusIndicator : public CCNode {
    CCDrawNode* m_dot = nullptr;
    CCLabelBMFont* m_label = nullptr;
    std::optional<ClipStatus> m_shown;

    bool init() override {
        if (!CCNode::init()) return false;
        this->setContentSize({70.f, 10.f});
        this->setAnchorPoint({1.f, 1.f});
        m_dot = CCDrawNode::create();
        // The node already premultiplies its colours; blending by alpha again would darken the glow.
        m_dot->setBlendFunc({GL_ONE, GL_ONE_MINUS_SRC_ALPHA});
        this->addChild(m_dot);
        m_label = CCLabelBMFont::create("", "bigFont.fnt");
        m_label->setScale(.22f);
        m_label->setAnchorPoint({1.f, .5f});
        m_label->setPosition({70.f, 5.f});
        this->addChild(m_label);
        this->schedule(schedule_selector(StatusIndicator::refresh), .25f);
        this->refresh(0.f);
        return true;
    }

    void refresh(float) {
        auto status = g_status.load();
        this->setVisible(Mod::get()->getSettingValue<bool>("show-status"));
        if (m_shown == status) return;
        m_shown = status;

        char const* text = "ClipDeck closed";
        ccColor3B color = {255, 80, 80};
        if (status == ClipStatus::Ready) {
            text = "Ready";
            color = {90, 230, 110};
        } else if (status == ClipStatus::NotRecording) {
            text = "Not recording";
            color = {255, 165, 50};
        }
        m_label->setString(text);
        m_label->setColor(color);
        m_dot->clear();
        float textWidth = m_label->getContentSize().width * m_label->getScale();
        this->drawLight({70.f - textWidth - 6.f, 5.f}, ccc4FFromccc3B(color));
    }

    // A round light with a soft glow: faint rings, adding up towards the middle.
    void drawLight(CCPoint center, ccColor4F color) {
        constexpr float RADIUS = 2.5f;
        constexpr int GLOW_RINGS = 5;
        for (int ring = GLOW_RINGS; ring > 0; --ring) {
            this->drawCircle(center, RADIUS + ring * .7f, {color.r, color.g, color.b, .09f});
        }
        this->drawCircle(center, RADIUS, color);
    }

    // CCDrawNode's own dot comes out square in Geometry Dash.
    void drawCircle(CCPoint center, float radius, ccColor4F color) {
        constexpr int SIDES = 24;
        CCPoint points[SIDES];
        for (int i = 0; i < SIDES; ++i) {
            float angle = i * 2.f * 3.14159265f / SIDES;
            points[i] = CCPoint(center.x + radius * std::cos(angle), center.y + radius * std::sin(angle));
        }
        m_dot->drawPolygon(points, SIDES, color, 0.f, color);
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
    if (overlay->getChildByID("clipdeck-status"_spr)) return;
    auto indicator = StatusIndicator::create();
    indicator->setID("clipdeck-status"_spr);
    indicator->setLayoutOptions(AnchorLayoutOptions::create()->setAnchor(Anchor::TopRight)->setOffset({-3.f, -3.f}));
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
        // What the attempt ever was: both can be switched off before it ends.
        bool practice = false;
        bool noclip = false;
    };

    matjson::Value describe(char const* result, int endPercent, int64_t endMs) {
        auto f = m_fields.self();
        bool practice = f->practice || m_isPracticeMode;
        bool startPos = m_startPosObject != nullptr || m_isTestMode;
        return matjson::makeObject({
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

    void writeAttempt(char const* result, int endPercent) {
        auto f = m_fields.self();
        if (!f->open || !m_level) return;
        f->open = false;
        auto line = describe(result, endPercent, nowMs());
        g_lastAttempt = line;
        line["type"] = "attempt";
        appendLine(line);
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
        // Lets ClipDeck link clips saved with its own hotkey to this level.
        appendLine(matjson::makeObject({
            {"type", "level_enter"},
            {"level_id", m_level->m_levelID.value()},
            {"level_name", m_level->m_levelName},
            {"creator", m_level->m_creatorName},
            {"stars", m_level->m_stars.value()},
            {"length", m_level->m_levelLength},
            {"difficulty", difficultyName(m_level)},
        }));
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
        f->noclip = false;
        f->open = true;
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
        writeAttempt("completed", 100);
        PlayLayer::levelComplete();
    }

    void onQuit() {
        if (m_fields->open) writeAttempt("quit", this->getCurrentPercentInt());
        appendLine(matjson::makeObject({{"type", "level_exit"}}));
        PlayLayer::onQuit();
    }
};

static void sendCapture() {
    auto status = g_status.load();
    if (status != ClipStatus::Ready) {
        auto why = status == ClipStatus::Closed ? "Not clipped: ClipDeck isn't running" : "Not clipped: ClipDeck isn't recording";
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
    Notification::create("Sent to ClipDeck", NotificationIcon::Success)->show();
}

static CCMenu* makeCaptureMenu(CCObject* target, SEL_MenuHandler handler, CCPoint pos) {
    auto sprite = ButtonSprite::create("Capture", "goldFont.fnt", "GJ_button_01.png", .8f);
    sprite->setScale(.7f);
    auto button = CCMenuItemSpriteExtra::create(sprite, target, handler);
    auto menu = CCMenu::create();
    menu->addChild(button);
    menu->setPosition(pos);
    menu->setID("clipdeck-capture-menu");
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
