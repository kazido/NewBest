// Local test mod for ClipDeck. Not for publishing (Geode does not accept AI-written mods).
// Appends JSON lines to %LOCALAPPDATA%\ClipDeck\gd-attempts.jsonl:
//   {"type":"attempt", ...}  one per finished attempt
//   {"type":"capture", ...}  the attempt the player asked to clip (Capture button)
#include <Geode/Geode.hpp>
#include <Geode/modify/PlayLayer.hpp>
#include <Geode/modify/PauseLayer.hpp>
#include <Geode/modify/EndLevelLayer.hpp>
#include <chrono>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <optional>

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

static void appendLine(matjson::Value const& line) {
    char* base = nullptr;
    size_t len = 0;
    _dupenv_s(&base, &len, "LOCALAPPDATA");
    auto dir = std::filesystem::path(base ? base : ".") / "ClipDeck";
    free(base);
    std::error_code ec;
    std::filesystem::create_directories(dir, ec);
    std::ofstream out(dir / "gd-attempts.jsonl", std::ios::app);
    out << line.dump(matjson::NO_INDENTATION) << "\n";
}

static std::optional<matjson::Value> g_lastAttempt; // last finished attempt
static int64_t g_pauseOpenedMs = 0;

class $modify(LoggedPlayLayer, PlayLayer) {
    struct Fields {
        int64_t start = 0;
        int startPercent = 0;
        int bestAtStart = 0;
        bool open = false;
    };

    matjson::Value describe(char const* result, int endPercent, int64_t endMs) {
        auto f = m_fields.self();
        bool practice = m_isPracticeMode;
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
        f->open = true;
    }

    void destroyPlayer(PlayerObject* player, GameObject* object) {
        bool wasDead = m_player1 && m_player1->m_isDead;
        PlayLayer::destroyPlayer(player, object);
        if (object == m_anticheatSpike || wasDead) return;
        if (!m_player1 || !m_player1->m_isDead) return; // noclip etc.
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
