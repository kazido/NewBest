// What New Best shows inside the game: its button on level pages (which opens the
// level in New Best), this session's numbers in the pause menu, the player card on your own profile, a
// card after beating a level, and short messages. Nothing shows while playing.
#include "shared.hpp"
#include <Geode/modify/EndLevelLayer.hpp>
#include <Geode/modify/LevelInfoLayer.hpp>
#include <Geode/modify/PauseLayer.hpp>
#include <Geode/modify/ProfilePage.hpp>
#include <Geode/ui/OverlayManager.hpp>
#include <Geode/ui/Popup.hpp>
#include <Geode/utils/string.hpp>
#include <fstream>

using namespace geode::prelude;

matjson::Value savedInfo(int levelId) {
    std::ifstream in(sharedDir() / "gd-levels.json");
    std::string text{std::istreambuf_iterator<char>(in), std::istreambuf_iterator<char>()};
    auto parsed = matjson::parse(text);
    if (!parsed) return nullptr;
    auto file = parsed.unwrap();
    auto key = std::to_string(levelId);
    if (!file.contains("levels") || !file["levels"].contains(key)) return nullptr;
    return file["levels"][key];
}

namespace {

std::string playtime(int64_t ms) {
    auto minutes = ms / 60000;
    if (minutes < 1) return "under 1m";
    if (minutes < 60) return fmt::format("{}m", minutes);
    return fmt::format("{}h {}m", minutes / 60, minutes % 60);
}

CCLabelBMFont* label(CCNode* parent, std::string const& text, CCPoint at, float scale, char const* font = "bigFont.fnt",
                     float maxWidth = 0.f) {
    auto made = CCLabelBMFont::create(text.c_str(), font);
    made->setScale(scale);
    if (maxWidth > 0.f) made->limitLabelWidth(maxWidth, scale, .1f);
    made->setPosition(at);
    parent->addChild(made);
    return made;
}

// A rounded dark or colored box with its bottom left at `at`.
CCScale9Sprite* box(CCNode* parent, CCPoint at, CCSize size, ccColor3B color, GLubyte opacity) {
    auto made = CCScale9Sprite::create("square02b_001.png", {0.f, 0.f, 80.f, 80.f});
    // Drawn large and scaled down, so the corners stay small.
    made->setContentSize(size * 4.f);
    made->setScale(.25f);
    made->setColor(color);
    made->setOpacity(opacity);
    made->setAnchorPoint({0.f, 0.f});
    made->setPosition(at);
    parent->addChild(made);
    return made;
}

CCMenuItemSpriteExtra* button(CCMenu* menu, char const* text, CCPoint at, CCObject* target, SEL_MenuHandler handler,
                              char const* texture = "GJ_button_01.png", float scale = .6f) {
    auto sprite = ButtonSprite::create(text, "goldFont.fnt", texture, .8f);
    sprite->setScale(scale);
    auto made = CCMenuItemSpriteExtra::create(sprite, target, handler);
    made->setPosition(at);
    menu->addChild(made);
    return made;
}

void askForCard(matjson::Value line, char const* card, bool copy) {
    line["type"] = "card";
    line["card"] = card;
    line["copy"] = copy;
    appendLine(line);
}

// The player card, from your own profile.
class CardPopup : public Popup {
    char const* m_card = "hardest";
    CCMenu* m_menu = nullptr;
    CCNode* m_preview = nullptr;
    CCMenuItemSpriteExtra* m_tabs[2] = {};
    int64_t m_shown = 0;
    bool m_drawn = false;
    float m_waited = 0.f;

    void showPicture() {
        m_preview->removeAllChildren();
        auto file = sharedDir() / "gd-cards" / fmt::format("{}.png", m_card);
        auto path = string::wideToUtf8(file.wstring());
        std::error_code ec;
        CCSprite* picture = nullptr;
        if (std::filesystem::exists(file, ec)) {
            CCTextureCache::sharedTextureCache()->removeTextureForKey(path.c_str());
            picture = CCSprite::create(path.c_str());
        }
        m_drawn = picture != nullptr;
        if (!picture) {
            label(m_preview, clipStatus() == ClipStatus::Closed ? "Open New Best to draw your card" : "Drawing your card...",
                  {0.f, 0.f}, .4f);
            return;
        }
        picture->setScale(304.f / picture->getContentSize().width);
        m_preview->addChild(picture);
    }

    void showTabs() {
        for (int i = 0; i < 2; ++i) {
            if (m_tabs[i]) m_tabs[i]->removeFromParent();
        }
        auto texture = [this](char const* card) { return std::string(card) == m_card ? "GJ_button_02.png" : "GJ_button_04.png"; };
        m_tabs[0] = button(m_menu, "Hardest", {m_size.width / 2.f - 46.f, 214.f}, this, menu_selector(CardPopup::onHardest), texture("hardest"), .55f);
        m_tabs[1] = button(m_menu, "Demons", {m_size.width / 2.f + 46.f, 214.f}, this, menu_selector(CardPopup::onDemons), texture("demons"), .55f);
    }

    void choose(char const* card) {
        m_card = card;
        this->showTabs();
        this->showPicture();
        askForCard(matjson::makeObject({}), m_card, false);
    }

    void onHardest(CCObject*) { this->choose("hardest"); }
    void onDemons(CCObject*) { this->choose("demons"); }

    void onShare(CCObject*) {
        if (clipStatus() == ClipStatus::Closed) {
            Notification::create("Open New Best to share your card", NotificationIcon::Warning)->show();
            return;
        }
        askForCard(matjson::makeObject({}), m_card, true);
    }

    // Shows the picture New Best has just drawn.
    void refresh(float dt) {
        // With nothing to show yet, New Best may only just have been opened.
        m_waited = m_drawn || clipStatus() == ClipStatus::Closed ? 0.f : m_waited + dt;
        if (m_waited >= 5.f) {
            m_waited = 0.f;
            askForCard(matjson::makeObject({}), m_card, false);
            this->showPicture();
        }
        if (cardStamp() == m_shown) return;
        m_shown = cardStamp();
        this->showPicture();
    }

    bool init() {
        if (!Popup::init(340.f, 270.f)) return false;
        this->setTitle("Player card");
        m_menu = CCMenu::create();
        m_menu->setPosition({0.f, 0.f});
        m_mainLayer->addChild(m_menu);
        m_preview = CCNode::create();
        m_preview->setPosition({m_size.width / 2.f, 115.f});
        m_mainLayer->addChild(m_preview);
        button(m_menu, "Share", {m_size.width / 2.f, 18.f}, this, menu_selector(CardPopup::onShare), "GJ_button_01.png", .65f);
        m_shown = cardStamp();
        this->choose("hardest");
        this->schedule(schedule_selector(CardPopup::refresh), .25f);
        return true;
    }

public:
    static CardPopup* create() {
        auto made = new CardPopup();
        if (made->init()) {
            made->autorelease();
            return made;
        }
        delete made;
        return nullptr;
    }
};

// Whether something is being played right now.
bool playing() {
    if (auto editor = LevelEditorLayer::get()) return editor->m_playbackMode == PlaybackMode::Playing;
    auto play = PlayLayer::get();
    if (!play) return false;
    return !(play->m_isPaused || play->m_hasCompletedLevel || (play->m_player1 && play->m_player1->m_isDead));
}

// Shows New Best's messages, and only when nothing is being played: after a
// death, in the pause menu, on the end screen or in the menus. Also equips a kit
// asked for in the app.
class Messages : public CCNode {
    static constexpr float SHOWN_FOR = 2.5f;
    // Seen for this long, it needn't come back after the next death.
    static constexpr float SEEN = 1.f;

    CCScale9Sprite* m_back = nullptr;
    CCLabelBMFont* m_label = nullptr;
    std::vector<std::string> m_waiting;
    std::optional<matjson::Value> m_equip;
    float m_seen = 0.f;

    bool init() override {
        if (!CCNode::init()) return false;
        auto size = CCDirector::get()->getWinSize();
        this->setPosition({size.width / 2.f, 14.f});
        m_back = box(this, {0.f, 0.f}, {10.f, 18.f}, {0, 0, 0}, 170);
        m_back->setAnchorPoint({.5f, .5f});
        m_label = label(this, "", {0.f, 1.f}, .4f, "goldFont.fnt");
        m_back->setVisible(false);
        m_label->setVisible(false);
        this->schedule(schedule_selector(Messages::refresh), .1f);
        return true;
    }

    void next() {
        m_waiting.erase(m_waiting.begin());
        m_seen = 0.f;
    }

    void refresh(float dt) {
        auto news = takeInbox();
        for (auto& text : news.messages) m_waiting.push_back(std::move(text));
        if (news.equip) m_equip = std::move(news.equip);
        bool busy = playing();
        // Drawing the new icons' pictures would cost frames mid-attempt.
        if (m_equip && !busy) {
            auto locked = equipKit(*m_equip);
            m_waiting.push_back(locked ? fmt::format("Equipped, except {} you haven't unlocked", locked) : "Icons equipped");
            m_equip.reset();
        }
        if (busy && m_seen >= SEEN) next();
        else if (m_seen >= SHOWN_FOR) next();
        bool show = !busy && !m_waiting.empty();
        m_back->setVisible(show);
        m_label->setVisible(show);
        if (!show) return;
        m_seen += dt;
        m_label->setString(m_waiting.front().c_str());
        m_back->setContentSize({(m_label->getScaledContentWidth() + 16.f) * 4.f, 72.f});
    }

public:
    static Messages* create() {
        auto made = new Messages();
        if (made->init()) {
            made->autorelease();
            return made;
        }
        delete made;
        return nullptr;
    }
};

void addMessages() {
    auto overlay = OverlayManager::get();
    if (overlay->getChildByID("newbest-messages"_spr)) return;
    auto made = Messages::create();
    made->setID("newbest-messages"_spr);
    overlay->addChild(made);
}

} // namespace

$on_game(Loaded) {
    addMessages();
}

// A texture reload empties the overlay.
$on_game(TexturesLoaded) {
    addMessages();
}

class $modify(NewBestLevelPage, LevelInfoLayer) {
    bool init(GJGameLevel* level, bool challenge) {
        if (!LevelInfoLayer::init(level, challenge)) return false;
        auto menu = this->getChildByID("left-side-menu");
        if (!menu) return true;
        auto top = CCSprite::create("newbest.png"_spr);
        auto sprite = CircleButtonSprite::create(top, CircleBaseColor::Green, CircleBaseSize::Medium);
        auto made = CCMenuItemSpriteExtra::create(sprite, this, menu_selector(NewBestLevelPage::onNewBest));
        made->setID("newbest-button"_spr);
        menu->addChild(made);
        menu->updateLayout();
        return true;
    }

    void onNewBest(CCObject*) {
        if (!m_level) return;
        if (clipStatus() == ClipStatus::Closed) {
            Notification::create("Open New Best to see this level", NotificationIcon::Warning)->show();
            return;
        }
        // Only the program in front may hand that on, and the click was in the game.
        AllowSetForegroundWindow(ASFW_ANY);
        appendLine(levelLine("open", m_level));
    }
};

class $modify(NewBestPause, PauseLayer) {
    void customSetup() {
        PauseLayer::customSetup();
        auto play = PlayLayer::get();
        if (!play || !play->m_level) return;
        auto const& session = sessionFor(play->m_level);
        std::string best;
        if (!play->m_level->isPlatformer()) {
            if (session.best > 0) best = fmt::format("\nBest: {}%", session.best);
            else if (session.runTo > 0) best = fmt::format("\nBest run: {}-{}%", session.runFrom, session.runTo);
        }
        auto text = fmt::format("This session\nAttempts: {}{}\nTime: {}", session.attempts, best, playtime(session.playedMs));
        auto made = CCLabelBMFont::create(text.c_str(), "bigFont.fnt");
        made->setScale(.3f);
        made->setOpacity(200);
        made->setAnchorPoint({0.f, 1.f});
        made->setPosition({8.f, CCDirector::get()->getWinSize().height - 8.f});
        made->setID("newbest-session"_spr);
        this->addChild(made);
    }
};

class $modify(NewBestProfile, ProfilePage) {
    bool init(int accountID, bool ownProfile) {
        if (!ProfilePage::init(accountID, ownProfile)) return false;
        if (!ownProfile) return true;
        auto menu = m_mainLayer->getChildByID("left-menu");
        if (!menu) return true;
        auto sprite = ButtonSprite::create("Card", "goldFont.fnt", "GJ_button_01.png", .8f);
        sprite->setScale(.6f);
        auto made = CCMenuItemSpriteExtra::create(sprite, this, menu_selector(NewBestProfile::onCard));
        made->setID("newbest-card-button"_spr);
        menu->addChild(made);
        menu->updateLayout();
        return true;
    }

    void onCard(CCObject*) { CardPopup::create()->show(); }
};

class $modify(NewBestEndLayer, EndLevelLayer) {
    void customSetup() {
        EndLevelLayer::customSetup();
        if (!g_beaten) return;
        saveKitPictures(g_beaten->kit);
        auto size = CCDirector::get()->getWinSize();
        auto card = CCNode::create();
        card->setPosition({6.f, size.height / 2.f - 62.f});
        card->setID("newbest-beaten"_spr);
        m_mainLayer->addChild(card);
        constexpr float WIDTH = 80.f, MIDDLE = WIDTH / 2.f;
        box(card, {0.f, 0.f}, {WIDTH, 124.f}, {0, 0, 0}, 170);
        label(card, "Completed!", {MIDDLE, 111.f}, .45f, "goldFont.fnt", WIDTH - 8.f);
        label(card, "Attempts", {MIDDLE, 92.f}, .25f);
        label(card, std::to_string(g_beaten->attempts), {MIDDLE, 78.f}, .5f, "bigFont.fnt", WIDTH - 8.f);
        label(card, "Time played", {MIDDLE, 58.f}, .25f);
        label(card, playtime(g_beaten->playedMs), {MIDDLE, 44.f}, .45f, "bigFont.fnt", WIDTH - 8.f);
        auto menu = CCMenu::create();
        menu->setPosition({0.f, 0.f});
        card->addChild(menu);
        button(menu, "Share", {MIDDLE, 18.f}, this, menu_selector(NewBestEndLayer::onShareBeaten), "GJ_button_01.png", .55f);
        handleTouchPriority(this);
    }

    void onShareBeaten(CCObject*) {
        if (!g_beaten) return;
        if (clipStatus() == ClipStatus::Closed) {
            Notification::create("Open New Best to share it", NotificationIcon::Warning)->show();
            return;
        }
        askForCard(matjson::makeObject({
            {"level_id", g_beaten->levelId},
            {"level_name", g_beaten->name},
            {"creator", g_beaten->creator},
            {"difficulty", g_beaten->difficulty},
            {"attempts", g_beaten->attempts},
            {"played_ms", g_beaten->playedMs},
        }), "beaten", true);
    }
};
