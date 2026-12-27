// The start positions of a level's linked copies, read from the copies saved in
// the game. Nothing is written to any level.
#include "shared.hpp"
#include <Geode/Geode.hpp>
#include <Geode/utils/general.hpp>
#include <Geode/utils/string.hpp>

using namespace geode::prelude;

namespace {

// How an object in a level's text begins when it is a start position (ID 31).
constexpr std::string_view START_POS = "1,31,";
// A level's text counts height from the ground, the game from this far below it.
constexpr float GROUND = 90.f;

// The next part of the text up to a separator, taken off its front.
std::string_view take(std::string_view& text, char separator) {
    auto end = text.find(separator);
    auto part = text.substr(0, end);
    text.remove_prefix(end == std::string_view::npos ? text.size() : end + 1);
    return part;
}

// Where an object is: keys 2 and 3 of its "key,value,..." text.
std::optional<CCPoint> placeOf(std::string_view object) {
    std::optional<float> x, y;
    while (!object.empty() && !(x && y)) {
        auto key = take(object, ',');
        auto value = take(object, ',');
        if (key != "2" && key != "3") continue;
        auto number = utils::numFromString<float>(value);
        if (!number) return std::nullopt;
        (key == "2" ? x : y) = number.unwrap();
    }
    if (!x || !y) return std::nullopt;
    return CCPoint{*x, *y + GROUND};
}

}

std::vector<std::string> copyData(matjson::Value const& copies) {
    std::vector<std::string> found;
    auto add = [&](GJGameLevel* level) {
        if (level && !level->m_levelString.empty()) found.emplace_back(level->m_levelString);
    };
    for (auto const& copy : copies) {
        auto id = copy["id"].asInt().unwrapOr(0);
        if (id > 0) {
            add(GameLevelManager::get()->getSavedLevel(id));
            continue;
        }
        // Made on this PC: known by name only.
        auto name = utils::string::toLower(copy["name"].asString().unwrapOr(""));
        for (auto level : CCArrayExt<GJGameLevel*>(LocalLevelManager::get()->m_localLevels)) {
            if (utils::string::toLower(std::string(level->m_levelName)) == name) add(level);
        }
    }
    return found;
}

std::vector<StartPosData> startPositionsIn(std::vector<std::string> const& levels) {
    std::vector<StartPosData> found;
    for (int copy = 0; copy < static_cast<int>(levels.size()); ++copy) {
        auto const& saved = levels[copy];
        // Saved compressed, which never has a ';' in it.
        std::string text = saved.find(';') == std::string::npos
            ? std::string(ZipUtils::decompressString(saved, false, 0))
            : saved;
        std::string_view rest = text;
        while (!rest.empty()) {
            auto object = take(rest, ';');
            if (!object.starts_with(START_POS)) continue;
            if (auto at = placeOf(object)) found.push_back({at->x, at->y, std::string(object), copy});
        }
    }
    return found;
}
