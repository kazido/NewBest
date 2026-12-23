// What the mod's files have in common.
#pragma once

#include <Geode/Geode.hpp>
#include <cstdlib>
#include <filesystem>
#include <string>

// The folder shared with ClipDeck.
inline std::filesystem::path sharedDir() {
    wchar_t* base = nullptr;
    size_t len = 0;
    _wdupenv_s(&base, &len, L"LOCALAPPDATA");
    auto dir = std::filesystem::path(base ? base : L".") / "ClipDeck";
    free(base);
    return dir;
}

// The difficulty as the game shows it: "Insane", "Extreme Demon", "Unrated Hard", ...
std::string difficultyName(GJGameLevel* level);

// Writes what ClipDeck's player card shows. Call on the game thread, out of a level
// or on leaving one.
void savePlayerCard();
