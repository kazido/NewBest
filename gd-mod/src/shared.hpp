// What the mod's files have in common.
#pragma once

#include <Geode/Geode.hpp>
#include <cstdint>
#include <cstdlib>
#include <filesystem>
#include <optional>
#include <string>
#include <system_error>
#include <vector>

// The folder shared with New Best.
inline std::filesystem::path sharedDir() {
    wchar_t* base = nullptr;
    size_t len = 0;
    _wdupenv_s(&base, &len, L"LOCALAPPDATA");
    auto dir = std::filesystem::path(base ? base : L".") / "ClipDeck";
    free(base);
    return dir;
}

// Nine of them, named as New Best knows them.
struct IconKind {
    char const* name;
    IconType type;
};
inline constexpr IconKind ICON_KINDS[] = {
    {"cube", IconType::Cube},   {"ship", IconType::Ship},     {"ball", IconType::Ball},
    {"ufo", IconType::Ufo},     {"wave", IconType::Wave},     {"robot", IconType::Robot},
    {"spider", IconType::Spider}, {"swing", IconType::Swing}, {"jetpack", IconType::Jetpack},
};

int64_t nowMs();

// The difficulty as the game shows it: "Insane", "Extreme Demon", "Unrated Hard", ...
std::string difficultyName(GJGameLevel* level);

// A log line about a level: its type and what New Best needs to know it by.
matjson::Value levelLine(char const* type, GJGameLevel* level);

// Adds a line to the log New Best reads, without waiting for the disk.
void appendLine(matjson::Value const& line);

// Ends the attempt in progress, before a jump to a start position restarts the level.
void leaveAttempt();

// A start position of a level, and its text as one object of it.
struct StartPosData {
    float x;
    float y;
    std::string object;
};
// The level data of each linked copy saved in the game. On the game thread.
std::vector<std::string> copyData(matjson::Value const& copies);
// Every start position in them. Slow for a big level; safe on any thread.
std::vector<StartPosData> startPositionsIn(std::vector<std::string> const& levels);

// A start position at a place, belonging to no level. On the game thread.
StartPosObject* newStartPos(cocos2d::CCPoint at);
// One that starts the way a practice checkpoint of this level was.
std::optional<StartPosData> startPosAt(CheckpointObject* checkpoint, PlayLayer* level);

enum class ClipStatus { Closed, NotRecording, Ready };
ClipStatus clipStatus();

// What New Best has said since the last look, oldest first.
struct Inbox {
    std::vector<std::string> messages;
    std::optional<matjson::Value> equip;
};
Inbox takeInbox();
// Changes when a card picture has been drawn again.
int64_t cardStamp();

// Writes what New Best's player card shows. Call on the game thread, out of a level
// or on leaving one.
void savePlayerCard();

// The icons and colors equipped now.
matjson::Value currentKit();
// Draws a kit's icons for New Best, if not drawn before. On the game thread.
void saveKitPictures(matjson::Value const& kit);
// Equips what of a kit is unlocked. Returns how many parts are not.
int equipKit(matjson::Value const& kit);
// An icon of a kit as the game draws it.
SimplePlayer* kitIcon(matjson::Value const& kit, IconKind const& kind);

// What was played of a level since the game was started.
struct Session {
    int attempts = 0;
    // Furthest from 0 in normal mode.
    int best = 0;
    // The longest run from a start position.
    int runFrom = 0;
    int runTo = 0;
    int64_t playedMs = 0;

    void reached(int from, int to) {
        if (from == 0) best = std::max(best, to);
        else if (to - from > runTo - runFrom) runFrom = from, runTo = to;
    }
};
Session& sessionFor(GJGameLevel* level);

// A real completion just now, for the end screen.
struct Beaten {
    int levelId = 0;
    std::string name;
    std::string creator;
    std::string difficulty;
    int attempts = 0;
    int64_t playedMs = 0;
    matjson::Value kit;
};
extern std::optional<Beaten> g_beaten;

// What New Best last saved about a level; null if it never has.
matjson::Value savedInfo(int levelId);
