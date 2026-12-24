// The practice spot, after Skate's session marker: holding one key saves the start
// position you're on (usually in a start position copy), another jumps to it and back.
// The jump stays in the level being played, so it is instant: the saved start
// position is made again there, and the game treats it like any other, so nothing
// done from it counts as progress.
#include "shared.hpp"
#include <Geode/Geode.hpp>
#include <Geode/loader/SettingV3.hpp>
#include <Geode/modify/PlayLayer.hpp>
#include <Geode/utils/string.hpp>
#include <algorithm>
#include <chrono>
#include <thread>

using namespace geode::prelude;

namespace {

// Whether a saved level is this one: by ID, or by name for one made on this PC.
bool isLevel(matjson::Value const& saved, int id, std::string const& name) {
    auto savedId = saved["id"].asInt().unwrapOr(0);
    if (savedId > 0 || id > 0) return savedId == id;
    return utils::string::toLower(saved["name"].asString().unwrapOr("")) == utils::string::toLower(name);
}

std::vector<matjson::Value> spots() {
    return Mod::get()->getSavedValue<std::vector<matjson::Value>>("spots");
}

// The newest spot that belongs to this level: set in it, or in a copy of it, as
// the game records or New Best links them.
std::optional<matjson::Value> spotFor(GJGameLevel* level) {
    int id = level->m_levelID.value();
    std::string name = level->m_levelName;
    int original = level->m_originalLevel.value();
    auto info = id > 0 ? savedInfo(id) : matjson::Value(nullptr);
    std::optional<matjson::Value> found;
    int64_t newest = 0;
    for (auto const& spot : spots()) {
        int from = spot["original"].asInt().unwrapOr(0);
        bool belongs = isLevel(spot, id, name) || (id > 0 && from == id)
            // Set in what this is a copy of, or in another copy of it.
            || (original > 0 && (from == original || spot["id"].asInt().unwrapOr(0) == original));
        if (!belongs && info.contains("copies")) {
            for (auto const& copy : info["copies"]) {
                belongs = belongs || isLevel(spot, copy["id"].asInt().unwrapOr(0), copy["name"].asString().unwrapOr(""));
            }
        }
        auto at = spot["at_ms"].asInt().unwrapOr(0);
        if (belongs && at >= newest) {
            newest = at;
            found = spot;
        }
    }
    return found;
}

// A start position like the saved one, belonging to no level.
StartPosObject* makeStartPos(matjson::Value const& spot) {
    auto settings = spot["object"].asString().unwrapOr("");
    if (settings.empty()) return nullptr;
    auto object = static_cast<StartPosObject*>(GameObject::createWithKey(31));
    if (!object) return nullptr;
    object->firstSetup();
    object->customSetup();
    CCPoint at{
        static_cast<float>(spot["x"].asDouble().unwrapOr(0.0)),
        static_cast<float>(spot["y"].asDouble().unwrapOr(0.0)),
    };
    object->setStartPos(at);
    object->setPosition(at);
    object->loadSettingsFromString(settings);
    return object;
}

}

class $modify(SpotPlayLayer, PlayLayer) {
    struct Fields {
        // Keys pressed while the level is still loading, or closing, do nothing.
        bool playing = false;
        // The start position made for the spot, and what it took the place of.
        Ref<StartPosObject> spot;
        Ref<StartPosObject> from;
        bool fromTestMode = false;
    };

    void setupHasCompleted() {
        PlayLayer::setupHasCompleted();
        m_fields->playing = true;
    }

    void onQuit() {
        m_fields->playing = false;
        PlayLayer::onQuit();
    }

    // Restarts the level from a start position, or from 0 with none.
    void restartFrom(StartPosObject* startPos, bool testMode) {
        leaveAttempt();
        this->setActiveStartPosObject(startPos);
        m_isTestMode = testMode;
        // As the game switches start positions itself; checkpoints go too.
        this->resetLevelFromStart();
        this->updateVisibility(0.f);
        this->updateCamera(0.f);
        this->updateTestModeLabel();
        this->startMusic();
    }

    // To the spot, or if already there, back to where the jump was made from.
    void loadSpot() {
        auto f = m_fields.self();
        if (!f->playing || m_isPaused || m_hasCompletedLevel || m_levelEndAnimationStarted || !m_level) return;
        if (f->spot && m_startPosObject == f->spot.data()) {
            this->restartFrom(f->from, f->fromTestMode);
            return;
        }
        auto saved = spotFor(m_level);
        if (!saved) return;
        auto made = makeStartPos(*saved);
        if (!made) return;
        f->from = m_startPosObject;
        f->fromTestMode = m_isTestMode;
        f->spot = made;
        this->restartFrom(made, true);
    }

    // Saves the start position being played from. Nothing is shown while playing:
    // a sound says it worked.
    void saveSpot() {
        auto f = m_fields.self();
        if (!f->playing || !m_level) return;
        auto startPos = m_startPosObject;
        if (!startPos) {
            if (m_isPaused) Notification::create("No start position to save", NotificationIcon::Warning)->show();
            return;
        }
        // Already the saved one.
        if (startPos == f->spot.data()) return;

        int id = m_level->m_levelID.value();
        std::string name = m_level->m_levelName;
        auto all = spots();
        std::erase_if(all, [&](matjson::Value const& spot) { return isLevel(spot, id, name); });
        auto at = startPos->getStartPos();
        all.push_back(matjson::makeObject({
            {"id", id},
            {"name", name},
            {"original", m_level->m_originalLevel.value()},
            {"x", at.x},
            {"y", at.y},
            {"object", std::string(startPos->getSaveString(this))},
            {"at_ms", nowMs()},
        }));
        Mod::get()->setSavedValue("spots", all);
        // Now rather than on closing, so a crash doesn't lose it.
        (void)Mod::get()->saveData();

        FMODAudioEngine::sharedEngine()->playEffect("buyItem01.ogg");
        if (m_isPaused) Notification::create("Practice spot saved", NotificationIcon::Success)->show();
    }
};

static void onSpotKey(char const* setting, void (SpotPlayLayer::*action)()) {
    listenForKeybindSettingPresses(setting, [action](Keybind const&, bool down, bool repeat, double) {
        auto play = PlayLayer::get();
        if (play && down && !repeat) (static_cast<SpotPlayLayer*>(play)->*action)();
    });
}

// Saving takes a hold, so a tap never overwrites the spot.
static constexpr auto HOLD_TO_SAVE = std::chrono::milliseconds(500);

static void onSaveKey() {
    listenForKeybindSettingPresses("spot-set", [](Keybind const&, bool down, bool repeat, double) {
        // Changed by every press and release, so letting go early cancels the wait.
        static int held = 0;
        if (repeat) return;
        int press = ++held;
        if (!down) return;
        std::thread([press] {
            std::this_thread::sleep_for(HOLD_TO_SAVE);
            queueInMainThread([press] {
                auto play = PlayLayer::get();
                if (play && press == held) static_cast<SpotPlayLayer*>(play)->saveSpot();
            });
        }).detach();
    });
}

$on_mod(Loaded) {
    onSaveKey();
    onSpotKey("spot-load", &SpotPlayLayer::loadSpot);
}
