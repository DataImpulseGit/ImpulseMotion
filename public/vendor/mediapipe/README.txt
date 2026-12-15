@mediapipe/tasks-vision 1.4.0 (Apache 2.0, see LICENSE and NOTICE), copied from the npm package.
Files kept: vision_bundle.mjs, wasm/vision_wasm_internal.{js,wasm} (the SIMD build, the only one there is).
Change made: the sourceMappingURL comment at the end of vision_bundle.mjs was removed (the map is not shipped).
hand_landmarker.task is Google's hand_landmarker model bundle (float16, Apache 2.0).

Served to components/mo/hands/engine.ts only, after the person turned the hands on. The library tries to
send usage measures to odml.pa.googleapis.com: the connect-src of next.config.ts blocks it. Keep it so.
