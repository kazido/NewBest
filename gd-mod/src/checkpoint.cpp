// Start positions made here: from their place alone, or with the state a
// practice checkpoint holds. A start position has no room for the rest of a
// checkpoint (moved objects, colors), so that is left behind.
#include "shared.hpp"
#include <Geode/Geode.hpp>

using namespace geode::prelude;

namespace {

// The speed portal a player's speed stands for: 0.7, 0.9, 1.1, 1.3 or 1.6.
Speed speedOf(float speed) {
    if (speed < .8f) return Speed::Slow;
    if (speed < 1.f) return Speed::Normal;
    if (speed < 1.2f) return Speed::Fast;
    if (speed < 1.5f) return Speed::Faster;
    return Speed::Fastest;
}

int gamemodeOf(PlayerCheckpoint const* player) {
    if (player->m_isShip) return 1;
    if (player->m_isBall) return 2;
    if (player->m_isBird) return 3;
    if (player->m_isDart) return 4;
    if (player->m_isRobot) return 5;
    if (player->m_isSpider) return 6;
    if (player->m_isSwing) return 7;
    return 0;
}

}

StartPosObject* newStartPos(CCPoint at) {
    auto object = static_cast<StartPosObject*>(GameObject::createWithKey(31));
    if (!object) return nullptr;
    object->firstSetup();
    object->customSetup();
    object->setStartPos(at);
    object->setPosition(at);
    return object;
}

std::optional<StartPosData> startPosAt(CheckpointObject* checkpoint, PlayLayer* level) {
    auto player = checkpoint ? checkpoint->m_player1Checkpoint : nullptr;
    if (!player) return std::nullopt;
    CCPoint at = player->m_position;
    auto object = newStartPos(at);
    if (!object || !object->m_startSettings) return std::nullopt;

    auto settings = object->m_startSettings;
    auto const& state = checkpoint->m_gameState;
    settings->m_startMode = gamemodeOf(player);
    settings->m_startSpeed = speedOf(player->m_playerSpeed);
    settings->m_startMini = player->m_isMini;
    settings->m_isFlipped = player->m_isUpsideDown;
    settings->m_reverseGameplay = player->m_isGoingLeft;
    settings->m_rotateGameplay = player->m_isSideways;
    // The game gives a start position this much upward or downward speed.
    settings->m_yVelocity = static_cast<float>(player->m_yVelocityUnrounded);
    settings->m_startDual = state.m_isDualMode;
    settings->m_mirrorMode = state.m_isFlipped;
    settings->m_targetChannel = state.m_currentChannel;
    settings->m_freeMode = state.m_isFreeMode;
    if (level->m_levelSettings) settings->m_twoPlayerMode = level->m_levelSettings->m_twoPlayerMode;
    // Never where the level itself starts from.
    settings->m_disableStartPos = true;

    return StartPosData{at.x, at.y, std::string(object->getSaveString(level))};
}
