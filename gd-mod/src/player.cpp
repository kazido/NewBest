// The player card: name, equipped icons and hardest demons, saved for ClipDeck
// on this PC as gd-player.json, with a picture of each icon in gd-player\.
#include "shared.hpp"
#include <Geode/modify/MenuLayer.hpp>
#include <chrono>
#include <fstream>
#include <set>
#include <system_error>

using namespace geode::prelude;

namespace {

struct Icon {
    char const* name;
    IconType type;
    int id;
};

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

// One icon as the game draws it (texture packs included), on a clear background.
bool drawIcon(Icon const& icon, ccColor3B primary, ccColor3B secondary, std::optional<ccColor3B> glow,
              std::filesystem::path const& file) {
    constexpr int SIZE = 100;
    auto player = SimplePlayer::create(1);
    player->updatePlayerFrame(icon.id, icon.type);
    // Not setColors, which misses the robot's and spider's parts.
    player->setColor(primary);
    player->setSecondColor(secondary);
    if (glow) player->setGlowOutline(*glow);
    else player->disableGlowOutline();
    player->setPosition({SIZE / 2.f, SIZE / 2.f});

    auto target = CCRenderTexture::create(SIZE, SIZE);
    if (!target) return false;
    target->beginWithClear(0, 0, 0, 0);
    player->visit();
    target->end();

    auto image = target->newCCImage(true);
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

// Every beaten demon of the highest tier beaten. The game doesn't order demons
// within a tier, so ClipDeck picks the hardest by its own ranking.
matjson::Value hardestBeaten() {
    int best = -1;
    std::string difficulty;
    std::set<int> seen;
    auto levels = matjson::Value::array();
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
        levels.push(matjson::makeObject({
            {"level_id", level->m_levelID.value()},
            {"level_name", level->m_levelName},
            {"creator", level->m_creatorName},
        }));
    };

    auto manager = GameLevelManager::get();
    for (auto saved : {manager->m_onlineLevels, manager->m_dailyLevels, manager->m_gauntletLevels}) {
        if (!saved) continue;
        // Some of these lists are keyed by text and some by number.
        for (auto key : CCArrayExt<CCObject*>(saved->allKeys())) {
            auto text = typeinfo_cast<CCString*>(key);
            auto level = text ? saved->objectForKey(text->getCString())
                              : saved->objectForKey(static_cast<CCInteger*>(key)->getValue());
            consider(static_cast<GJGameLevel*>(level));
        }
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

void savePlayerCard() {
    auto game = GameManager::get();
    auto primary = game->colorForIdx(game->m_playerColor.value());
    auto secondary = game->colorForIdx(game->m_playerColor2.value());
    std::optional<ccColor3B> glow;
    if (game->m_playerGlow) glow = game->colorForIdx(game->m_playerGlowColor.value());

    Icon const icons[] = {
        {"cube", IconType::Cube, game->m_playerFrame.value()},
        {"ship", IconType::Ship, game->m_playerShip.value()},
        {"ball", IconType::Ball, game->m_playerBall.value()},
        {"ufo", IconType::Ufo, game->m_playerBird.value()},
        {"wave", IconType::Wave, game->m_playerDart.value()},
        {"robot", IconType::Robot, game->m_playerRobot.value()},
        {"spider", IconType::Spider, game->m_playerSpider.value()},
        {"swing", IconType::Swing, game->m_playerSwing.value()},
        {"jetpack", IconType::Jetpack, game->m_playerJetpack.value()},
    };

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
        if (draw) allDrawn = drawIcon(icon, primary, secondary, glow, dir / file) && allDrawn;
        pictures[icon.name] = matjson::makeObject({{"id", icon.id}, {"file", file}});
        if (icon.type == game->m_playerIconType) mainIcon = icon.name;
    }
    if (draw && allDrawn) g_drawn = look;

    using namespace std::chrono;
    auto card = matjson::makeObject({
        {"version", 1},
        {"updated_ms", duration_cast<milliseconds>(system_clock::now().time_since_epoch()).count()},
        {"name", std::string(game->m_playerName)},
        {"main_icon", mainIcon},
        {"colors", matjson::makeObject({
            {"primary", hex(primary)},
            {"secondary", hex(secondary)},
            {"glow", glow ? matjson::Value(hex(*glow)) : matjson::Value(nullptr)},
        })},
        {"icons", pictures},
        {"hardest", hardestBeaten()},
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
