// Local test mod for ClipDeck. Not for publishing (Geode does not accept AI-written mods).
// Appends one JSON line per attempt to %LOCALAPPDATA%\ClipDeck\gd-attempts.jsonl.
#include <Geode/Geode.hpp>
#include <Geode/modify/PlayLayer.hpp>
#include <chrono>
#include <cstdlib>
#include <filesystem>
#include <fstream>

using namespace geode::prelude;

static int64_t nowMs() {
    using namespace std::chrono;
    return duration_cast<milliseconds>(system_clock::now().time_since_epoch()).count();
}

static std::filesystem::path logPath() {
    char const* base = std::getenv("LOCALAPPDATA");
    auto dir = std::filesystem::path(base ? base : ".") / "ClipDeck";
    std::error_code ec;
    std::filesystem::create_directories(dir, ec);
    return dir / "gd-attempts.jsonl";
}

class $modify(LoggedPlayLayer, PlayLayer) {
    struct Fields {
        int64_t start = 0;
        int startPercent = 0;
        int bestAtStart = 0;
        bool open = false;
    };

    void writeAttempt(char const* result, int endPercent) {
        auto f = m_fields.self();
        if (!f->open || !m_level) return;
        f->open = false;

        bool practice = m_isPracticeMode;
        bool startPos = m_startPosObject != nullptr || m_isTestMode;
        bool newBest = !practice && !startPos && endPercent > f->bestAtStart;

        auto line = matjson::makeObject({
            {"start_ms", f->start},
            {"end_ms", nowMs()},
            {"level_id", m_level->m_levelID.value()},
            {"level_name", m_level->m_levelName},
            {"creator", m_level->m_creatorName},
            {"stars", m_level->m_stars.value()},
            {"length", m_level->m_levelLength},
            {"attempt", m_attempts},
            {"practice", practice},
            {"start_pos", startPos},
            {"start_percent", f->startPercent},
            {"end_percent", endPercent},
            {"best_before", f->bestAtStart},
            {"result", result},
            {"new_best", newBest},
        });
        std::ofstream out(logPath(), std::ios::app);
        out << line.dump(matjson::NO_INDENTATION) << "\n";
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
        PlayLayer::onQuit();
    }
};
