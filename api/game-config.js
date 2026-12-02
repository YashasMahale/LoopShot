// Difficulty settings for each mode.
//
// The game (website and Android/iOS app) downloads these from /api/config every time
// it starts, so you can tune the game by editing this file and deploying (push to main).
// No new app version or Play Store review needed. Players get the new values on their
// next run once they've opened the game while online.
//
// h = number of successful taps in the current run (perfects don't count extra).
//
// speed: how fast the ball goes round, in radians per second (6.28 = one lap a second)
//   linear:      speed = base + step * h          (capped at max)
//   exponential: speed = base * growth ^ h        (capped at max)  -> set "growth"
//
// zone: half the width of the target arc, in radians (0.5 is about 1/12 of the ring each side)
//   linear:      zone = base - step * h           (never smaller than min)
//   exponential: zone = base * factor ^ h         (never smaller than min) -> set "factor"
//
// Keep numbers sensible: the game ignores values outside safe limits and falls back
// to the built-in settings.

const GAME_CONFIG = {
  version: 1,

  // App update prompts (Android app). Compare with versionCode in android/app/build.gradle.
  //   latestVersionCode: players on an older build get a "new version available" prompt
  //                      (at most once a day, they can skip it). Raise this only AFTER the
  //                      new version is live on Google Play, or the Store has nothing to offer.
  //   minVersionCode:    players on an older build MUST update: the game is blocked with only
  //                      an Update button. Use for breaking changes only.
  // The app also asks Google Play directly, so it prompts as soon as Play has a newer version.
  app: {
    android: { latestVersionCode: 5, minVersionCode: 0 },
    message: 'A new version of LoopShot is ready with fixes and improvements.'
  },

  modes: {
    easy: {
      speed: { base: 2.3, step: 0.045, max: 4.6 },
      zone: { base: 0.5, step: 0.0045, min: 0.2 }
    },
    hard: {
      speed: { base: 3.2, step: 0.12, max: 6.2 },
      zone: { base: 0.42, step: 0.011, min: 0.12 }
    },
    nightmare: {
      // speed doubles every hit, target shrinks by 1/8 every hit
      speed: { base: 1.8, growth: 2, max: 18 },
      zone: { base: 0.45, factor: 0.875, min: 0.08 }
    },
    free: {
      // relaxed: speed creeps up a little, and the target shrinks very, very slowly
      // (about 15% smaller after 100 hits, at its smallest after 300 hits)
      speed: { base: 2.0, step: 0.02, max: 3.4 },
      zone: { base: 0.52, step: 0.0008, min: 0.28 }
    }
  }
};

module.exports = { GAME_CONFIG };
