// The player card: name, equipped icons and hardest demons, saved for New Best
// on this PC as gd-player.json, with a picture of each icon in gd-player\.
// Also icon kits: what levels are beaten with (pictures in gd-kits\<look>\),
// and equipping one again.
#include "shared.hpp"
#include <Geode/modify/MenuLayer.hpp>
#include <chrono>
#include <fstream>
#include <map>
#include <set>
#include <system_error>
#include <vector>

using namespace geode::prelude;

namespace {

struct Icon {
    char const* name;
    IconType type;
    int id;
};

// The equipped icon of each kind, in ICON_KINDS order.
std::vector<Icon> equippedIcons(GameManager* game) {
    int const ids[] = {
        game->m_playerFrame.value(), game->m_playerShip.value(), game->m_playerBall.value(),
        game->m_playerBird.value(),  game->m_playerDart.value(), game->m_playerRobot.value(),
        game->m_playerSpider.value(), game->m_playerSwing.value(), game->m_playerJetpack.value(),
    };
    std::vector<Icon> icons;
    for (size_t i = 0; i < std::size(ICON_KINDS); ++i) icons.push_back({ICON_KINDS[i].name, ICON_KINDS[i].type, ids[i]});
    return icons;
}

// The look the pictures on disk were drawn from; empty to draw them again.
std::string g_drawn;

std::string hex(ccColor3B c) {
    return fmt::format("#{:02x}{:02x}{:02x}", c.r, c.g, c.b);
}

bool swapIn(std::filesystem::path const& aside, std::filesystem::path const& file) {
    std::error_code ec;
    std::filesystem::rename(aside, file, ec);
    return !ec;
}

// The image cut down to what is drawn in it, with its colours no longer
// premultiplied by alpha, which is what a PNG file holds. Every icon keeps the
// same scale, so their sizes still compare. Null when there is nothing drawn.
CCImage* trimmed(CCImage* source) {
    int width = source->getWidth(), height = source->getHeight();
    auto pixels = source->getData();
    int left = width, top = height, right = -1, bottom = -1;
    for (int y = 0; y < height; ++y) {
        for (int x = 0; x < width; ++x) {
            if (!pixels[(y * width + x) * 4 + 3]) continue;
            left = std::min(left, x);
            right = std::max(right, x);
            top = std::min(top, y);
            bottom = std::max(bottom, y);
        }
    }
    if (right < 0) return nullptr;

    int w = right - left + 1, h = bottom - top + 1;
    std::vector<unsigned char> out(w * h * 4);
    for (int y = 0; y < h; ++y) {
        for (int x = 0; x < w; ++x) {
            auto from = pixels + ((top + y) * width + left + x) * 4;
            auto to = out.data() + (y * w + x) * 4;
            int alpha = from[3];
            for (int c = 0; c < 3; ++c) {
                to[c] = alpha ? static_cast<unsigned char>(std::min(255, from[c] * 255 / alpha)) : 0;
            }
            to[3] = static_cast<unsigned char>(alpha);
        }
    }

    auto image = new CCImage();
    if (image->initWithImageData(out.data(), static_cast<int>(out.size()), CCImage::kFmtRawData, w, h, 8)) {
        return image;
    }
    image->release();
    return nullptr;
}

// One icon as the game draws it (texture packs included), on a clear background.
bool drawIcon(SimplePlayer* player, std::filesystem::path const& file) {
    constexpr int SIZE = 100;
    player->setPosition({SIZE / 2.f, SIZE / 2.f});

    auto target = CCRenderTexture::create(SIZE, SIZE);
    if (!target) return false;
    target->beginWithClear(0, 0, 0, 0);
    player->visit();
    target->end();

    auto drawn = target->newCCImage(true);
    if (!drawn) return false;
    auto image = trimmed(drawn);
    drawn->release();
    if (!image) return false;
    // Written aside and swapped in, like the card, so ClipDeck never loads half a
    // picture. The name still ends in .png: that is how the format is chosen.
    auto aside = file;
    aside.replace_extension(".tmp.png");
    bool saved = false;
    // string() throws for a path the system code page can't spell, and an
    // uncaught throw here would take the game down.
    try {
        saved = image->saveToFile(aside.string().c_str(), false);
    } catch (std::system_error const&) {}
    image->release();
    return saved && swapIn(aside, file);
}

// The demon tiers from easiest to hardest; -1 for anything that isn't a demon.
int demonTier(GJGameLevel* level) {
    if (level->m_demon.value() <= 0) return -1;
    switch (level->m_demonDifficulty) {
        case 3: return 0;
        case 4: return 1;
        case 5: return 3;
        case 6: return 4;
        default: return 2;
    }
}

// Calls `visit` with every level in one of the game's saved lists. Some lists are
// keyed by text and some by number.
template <class F>
void eachLevel(CCDictionary* saved, F visit) {
    if (!saved) return;
    for (auto key : CCArrayExt<CCObject*>(saved->allKeys())) {
        auto text = typeinfo_cast<CCString*>(key);
        auto object = text ? saved->objectForKey(text->getCString())
                           : saved->objectForKey(static_cast<CCInteger*>(key)->getValue());
        if (auto level = typeinfo_cast<GJGameLevel*>(object)) visit(level);
    }
}

// The game keeps a beaten level's progress but usually drops its name and
// creator, so look for them in every list that might still hold a copy.
std::map<int, std::pair<std::string, std::string>> knownNames(GameLevelManager* manager) {
    std::map<int, std::pair<std::string, std::string>> names;
    for (auto saved : {manager->m_onlineLevels, manager->m_dailyLevels, manager->m_gauntletLevels,
                       manager->m_downloadedLevels, manager->m_localLeaderboardLevels}) {
        eachLevel(saved, [&](GJGameLevel* level) {
            std::string name = level->m_levelName;
            if (!name.empty()) names[level->m_levelID.value()] = {name, std::string(level->m_creatorName)};
        });
    }
    return names;
}

// Every beaten demon of the highest tier beaten. The game doesn't order demons
// within a tier, so ClipDeck picks the hardest by its own ranking.
matjson::Value hardestBeaten() {
    int best = -1;
    std::string difficulty;
    std::set<int> seen;
    auto levels = matjson::Value::array();
    auto manager = GameLevelManager::get();
    auto names = knownNames(manager);
    auto consider = [&](GJGameLevel* level) {
        if (!level || level->m_normalPercent.value() < 100) return;
        int tier = demonTier(level);
        if (tier < 0 || tier < best) return;
        if (tier > best) {
            best = tier;
            difficulty = difficultyName(level);
            seen.clear();
            levels = matjson::Value::array();
        }
        if (!seen.insert(level->m_levelID.value()).second) return;
        // Empty when the game no longer has them; ClipDeck can still go by the id.
        std::pair<std::string, std::string> named{level->m_levelName, level->m_creatorName};
        if (named.first.empty()) {
            if (auto found = names.find(level->m_levelID.value()); found != names.end()) named = found->second;
        }
        levels.push(matjson::makeObject({
            {"level_id", level->m_levelID.value()},
            {"level_name", named.first},
            {"creator", named.second},
        }));
    };

    for (auto saved : {manager->m_onlineLevels, manager->m_dailyLevels, manager->m_gauntletLevels}) {
        eachLevel(saved, consider);
    }
    // Clubstep, Theory of Everything 2 and Deadlocked: the built-in demons.
    for (int id : {14, 18, 20}) consider(manager->getMainLevel(id, true));

    if (best < 0) return nullptr;
    return matjson::makeObject({{"difficulty", difficulty}, {"levels", levels}});
}

// Written aside and swapped in, so ClipDeck never reads half a file.
void replaceFile(std::filesystem::path const& file, std::string const& text) {
    auto aside = file;
    aside += ".tmp";
    {
        std::ofstream out(aside);
        out << text;
        if (!out) return;
    }
    swapIn(aside, file);
}

} // namespace

matjson::Value currentKit() {
    auto game = GameManager::get();
    auto icons = matjson::makeObject({});
    char const* mainIcon = "cube";
    int primary = game->m_playerColor.value(), secondary = game->m_playerColor2.value();
    int glow = game->m_playerGlow ? game->m_playerGlowColor.value() : -1;
    auto look = fmt::format("{},{},{}", primary, secondary, glow);
    for (auto const& icon : equippedIcons(game)) {
        icons[icon.name] = icon.id;
        look += fmt::format(",{}", icon.id);
        if (icon.type == game->m_playerIconType) mainIcon = icon.name;
    }
    return matjson::makeObject({
        // Names the folder of its pictures.
        {"look", fmt::format("{:016x}", std::hash<std::string>{}(look))},
        {"icons", icons},
        {"primary", primary},
        {"secondary", secondary},
        {"glow", glow < 0 ? matjson::Value(nullptr) : matjson::Value(glow)},
        {"main", mainIcon},
    });
}

static int number(matjson::Value const& value, int otherwise) {
    return static_cast<int>(value.asInt().unwrapOr(otherwise));
}

SimplePlayer* kitIcon(matjson::Value const& kit, IconKind const& kind) {
    auto game = GameManager::get();
    auto player = SimplePlayer::create(1);
    player->updatePlayerFrame(number(kit["icons"][kind.name], 1), kind.type);
    // Not setColors, which misses the robot's and spider's parts.
    player->setColor(game->colorForIdx(number(kit["primary"], 0)));
    player->setSecondColor(game->colorForIdx(number(kit["secondary"], 3)));
    auto glow = number(kit["glow"], -1);
    if (glow >= 0) player->setGlowOutline(game->colorForIdx(glow));
    else player->disableGlowOutline();
    return player;
}

void saveKitPictures(matjson::Value const& kit) {
    auto look = kit["look"].asString().unwrapOr("");
    if (look.empty()) return;
    auto dir = sharedDir() / "gd-kits" / look;
    std::error_code ec;
    std::filesystem::create_directories(dir, ec);
    for (auto const& kind : ICON_KINDS) {
        auto file = dir / fmt::format("{}.png", kind.name);
        if (!std::filesystem::exists(file, ec)) drawIcon(kitIcon(kit, kind), file);
    }
}

int equipKit(matjson::Value const& kit) {
    auto game = GameManager::get();
    int locked = 0;
    auto icon = [&](IconKind const& kind) -> std::optional<int> {
        auto id = number(kit["icons"][kind.name], 0);
        if (id <= 0) return std::nullopt;
        if (game->isIconUnlocked(id, kind.type)) return id;
        ++locked;
        return std::nullopt;
    };
    // In ICON_KINDS order.
    void (GameManager::*const set[])(int) = {
        &GameManager::setPlayerFrame, &GameManager::setPlayerShip, &GameManager::setPlayerBall,
        &GameManager::setPlayerBird,  &GameManager::setPlayerDart, &GameManager::setPlayerRobot,
        &GameManager::setPlayerSpider, &GameManager::setPlayerSwing, &GameManager::setPlayerJetpack,
    };
    for (size_t i = 0; i < std::size(ICON_KINDS); ++i) {
        if (auto id = icon(ICON_KINDS[i])) (game->*set[i])(*id);
    }
    // Each slot has its own unlocks; the game's glow takes either.
    auto color = [&](char const* key, bool first, bool second) -> std::optional<int> {
        auto id = number(kit[key], -1);
        if (id < 0) return std::nullopt;
        if ((first && game->isColorUnlocked(id, UnlockType::Col1)) || (second && game->isColorUnlocked(id, UnlockType::Col2))) return id;
        ++locked;
        return std::nullopt;
    };
    if (auto id = color("primary", true, false)) game->setPlayerColor(*id);
    if (auto id = color("secondary", false, true)) game->setPlayerColor2(*id);
    auto glow = color("glow", true, true);
    if (glow) game->setPlayerColor3(*glow);
    game->setPlayerGlow(number(kit["glow"], -1) >= 0);
    savePlayerCard();
    return locked;
}

void savePlayerCard() {
    auto game = GameManager::get();
    auto primary = game->colorForIdx(game->m_playerColor.value());
    auto secondary = game->colorForIdx(game->m_playerColor2.value());
    std::optional<ccColor3B> glow;
    if (game->m_playerGlow) glow = game->colorForIdx(game->m_playerGlowColor.value());

    auto const icons = equippedIcons(game);
    auto kit = currentKit();
    saveKitPictures(kit);

    auto dir = sharedDir();
    std::error_code ec;
    std::filesystem::create_directories(dir / "gd-player", ec);

    auto look = hex(primary) + hex(secondary) + (glow ? hex(*glow) : "");
    for (auto const& icon : icons) look += fmt::format(",{}", icon.id);
    bool draw = look != g_drawn;
    bool allDrawn = true;

    auto pictures = matjson::makeObject({});
    char const* mainIcon = "cube";
    for (auto const& icon : icons) {
        auto file = fmt::format("gd-player/{}.png", icon.name);
        if (draw) {
            auto const& kind = ICON_KINDS[&icon - icons.data()];
            allDrawn = drawIcon(kitIcon(kit, kind), dir / file) && allDrawn;
        }
        pictures[icon.name] = matjson::makeObject({{"id", icon.id}, {"file", file}});
        if (icon.type == game->m_playerIconType) mainIcon = icon.name;
    }
    if (draw && allDrawn) g_drawn = look;

    using namespace std::chrono;
    auto card = matjson::makeObject({
        {"version", 1},
        {"updated_ms", duration_cast<milliseconds>(system_clock::now().time_since_epoch()).count()},
        {"name", std::string(game->m_playerName)},
        // The totals the in-game profile shows.
        {"stars", GameStatsManager::get()->getStat("6")},
        {"moons", GameStatsManager::get()->getStat("28")},
        {"main_icon", mainIcon},
        {"colors", matjson::makeObject({
            {"primary", hex(primary)},
            {"secondary", hex(secondary)},
            {"glow", glow ? matjson::Value(hex(*glow)) : matjson::Value(nullptr)},
        })},
        {"icons", pictures},
        {"hardest", hardestBeaten()},
        {"kit", kit},
    });
    replaceFile(dir / "gd-player.json", card.dump(matjson::NO_INDENTATION));
}

// A new texture pack changes how the same icons look.
$on_game(TexturesUnloaded) {
    g_drawn.clear();
}

// The main menu comes up at start and after changing icons.
class $modify(MenuLayer) {
    bool init() {
        if (!MenuLayer::init()) return false;
        savePlayerCard();
        return true;
    }
};
