// A short tour of New Best for a new install. It only ever shows on the main
// menu, never in a level. "Not now" keeps a button there to open it later.

#include "shared.hpp"
#include <Geode/modify/MenuLayer.hpp>
#include <Geode/ui/Popup.hpp>

using namespace geode::prelude;

namespace {

// Saved: 0 not seen, 1 put off (the button shows), 2 done.
int tourState() {
    return Mod::get()->getSavedValue<int>("tour", 0);
}

void setTourState(int state) {
    Mod::get()->setSavedValue("tour", state);
}

struct Page {
    char const* title;
    char const* text;
};
constexpr Page PAGES[] = {
    {"New Best is connected", "Your runs are tracked by themselves.\nNothing shows while you play."},
    {"Start positions", "Q and E switch between them.\nHold V to mark a favorite, C jumps to it."},
    {"Capture", "Saves your last run as a clip,\nfrom the pause and end screens."},
    {"Level page", "The New Best button on a level\nopens it in New Best."},
};
constexpr int PAGE_COUNT = static_cast<int>(std::size(PAGES));

class TourPopup : public Popup {
    int m_page = 0;
    CCNode* m_body = nullptr;

    void addButton(CCMenu* menu, char const* text, float x, SEL_MenuHandler handler) {
        auto sprite = ButtonSprite::create(text, "goldFont.fnt", "GJ_button_01.png", .8f);
        sprite->setScale(.7f);
        auto made = CCMenuItemSpriteExtra::create(sprite, this, handler);
        made->setPosition({x, 30.f});
        menu->addChild(made);
    }

    void line(char const* text, char const* font, float y, float scale) {
        auto label = CCLabelBMFont::create(text, font, -1.f, kCCTextAlignmentCenter);
        label->setScale(scale);
        label->setPosition({m_size.width / 2.f, y});
        label->limitLabelWidth(m_size.width - 30.f, scale, .1f);
        m_body->addChild(label);
    }

    // Next frame: the button pressed is part of what gets replaced.
    void turnPage() {
        this->scheduleOnce(schedule_selector(TourPopup::showPage), 0.f);
    }

    void showPage(float = 0.f) {
        m_body->removeAllChildren();
        line(PAGES[m_page].title, "goldFont.fnt", 150.f, .8f);
        line(PAGES[m_page].text, "bigFont.fnt", 95.f, .4f);
        line(fmt::format("{} / {}", m_page + 1, PAGE_COUNT).c_str(), "chatFont.fnt", 58.f, .7f);
        auto menu = CCMenu::create();
        menu->setPosition({0.f, 0.f});
        m_body->addChild(menu);
        addButton(menu, m_page == 0 ? "Not now" : "Back", 70.f, menu_selector(TourPopup::onBack));
        addButton(menu, m_page == PAGE_COUNT - 1 ? "Done" : "Next", m_size.width - 70.f, menu_selector(TourPopup::onNext));
        handleTouchPriority(this);
    }

    void onBack(CCObject* sender) {
        if (m_page == 0) {
            this->onClose(sender);
            return;
        }
        --m_page;
        turnPage();
    }

    void onNext(CCObject* sender) {
        if (m_page == PAGE_COUNT - 1) {
            setTourState(2);
            this->removeFromParentAndCleanup(true);
            return;
        }
        ++m_page;
        turnPage();
    }

    bool init() {
        if (!Popup::init(340.f, 190.f)) return false;
        m_body = CCNode::create();
        m_mainLayer->addChild(m_body);
        showPage();
        return true;
    }

public:
    // Closed any other way than Done, it can be opened again from the menu.
    void onClose(CCObject* sender) override {
        if (tourState() == 0) setTourState(1);
        Popup::onClose(sender);
    }

    static TourPopup* create() {
        auto popup = new TourPopup();
        if (popup->init()) {
            popup->autorelease();
            return popup;
        }
        delete popup;
        return nullptr;
    }
};

// Sits on the main menu: opens the tour once New Best asks for it (its status
// may arrive a moment after the menu), then keeps the button while put off.
class TourWatch : public CCNode {
    CCMenu* m_menu = nullptr;

    void watch(float) {
        auto state = tourState();
        if (state == 0 && tourWanted()) {
            // Another popup first: wait for it to be gone.
            auto scene = CCDirector::get()->getRunningScene();
            if (scene && !scene->getChildByType<FLAlertLayer>(0)) TourPopup::create()->show();
        }
        if (m_menu) m_menu->setVisible(state == 1);
    }

    void onOpen(CCObject*) {
        TourPopup::create()->show();
    }

    bool init() override {
        if (!CCNode::init()) return false;
        auto size = CCDirector::get()->getWinSize();
        m_menu = CCMenu::create();
        m_menu->setPosition({0.f, 0.f});
        auto sprite = CCSprite::create("newbest.png"_spr);
        sprite->setScale(.8f);
        auto made = CCMenuItemSpriteExtra::create(sprite, this, menu_selector(TourWatch::onOpen));
        made->setPosition({30.f, size.height / 2.f});
        m_menu->addChild(made);
        m_menu->setVisible(false);
        this->addChild(m_menu);
        this->schedule(schedule_selector(TourWatch::watch), .5f);
        return true;
    }

public:
    static TourWatch* create() {
        auto node = new TourWatch();
        if (node->init()) {
            node->autorelease();
            return node;
        }
        delete node;
        return nullptr;
    }
};

}

class $modify(TourMenuLayer, MenuLayer) {
    bool init() {
        if (!MenuLayer::init()) return false;
        if (tourState() < 2) this->addChild(TourWatch::create());
        return true;
    }
};
