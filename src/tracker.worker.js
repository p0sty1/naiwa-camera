const MEDIAPIPE_MODULE = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/+esm";
const MEDIAPIPE_WASM = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/wasm";
const POSE_MODEL = "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task";
const FACE_MODEL = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";
const HAND_MODEL = "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";

const models = { pose: null, face: null, hand: null };
const modelModes = { pose: "VIDEO", face: "VIDEO", hand: "VIDEO" };
let desiredMode = "VIDEO";
let detailTurn = 0;
let detailsReady = false;

function cloneLandmarks(groups = []) {
  return groups.map((group) => group.map((point) => ({
    x: point.x,
    y: point.y,
    z: point.z ?? 0,
    visibility: point.visibility ?? 1,
    presence: point.presence ?? 1,
  })));
}

function cloneCategories(groups = []) {
  return groups.map((group) => group.map((category) => ({
    score: category.score,
    index: category.index,
    categoryName: category.categoryName,
    displayName: category.displayName,
  })));
}

async function createWithFallback(Task, options) {
  try {
    return await Task.createFromOptions(self.vision, {
      ...options,
      baseOptions: { ...options.baseOptions, delegate: "GPU" },
    });
  } catch (gpuError) {
    console.warn("Worker GPU delegate unavailable, using CPU", gpuError);
    return Task.createFromOptions(self.vision, {
      ...options,
      baseOptions: { ...options.baseOptions, delegate: "CPU" },
    });
  }
}

async function ensureMode(name, mode) {
  const model = models[name];
  if (!model || modelModes[name] === mode) return;
  await model.setOptions({ runningMode: mode });
  modelModes[name] = mode;
}

async function initialize() {
  try {
    const {
      FilesetResolver,
      PoseLandmarker,
      FaceLandmarker,
      HandLandmarker,
    } = await import(/* @vite-ignore */ MEDIAPIPE_MODULE);
    self.vision = await FilesetResolver.forVisionTasks(MEDIAPIPE_WASM);
    if (!self.ModuleFactory && self.vision.wasmLoaderPath) {
      importScripts(self.vision.wasmLoaderPath);
    }
    models.pose = await createWithFallback(PoseLandmarker, {
      baseOptions: { modelAssetPath: POSE_MODEL },
      runningMode: "VIDEO",
      numPoses: 1,
      minPoseDetectionConfidence: 0.5,
      minPosePresenceConfidence: 0.48,
      minTrackingConfidence: 0.45,
    });
    postMessage({ type: "ready", model: "pose" });

    try {
      models.face = await createWithFallback(FaceLandmarker, {
        baseOptions: { modelAssetPath: FACE_MODEL },
        runningMode: "VIDEO",
        numFaces: 1,
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: false,
        minFaceDetectionConfidence: 0.42,
        minFacePresenceConfidence: 0.42,
        minTrackingConfidence: 0.4,
      });
      postMessage({ type: "ready", model: "face" });
    } catch (error) {
      postMessage({ type: "model-error", model: "face", message: String(error) });
    }

    try {
      models.hand = await createWithFallback(HandLandmarker, {
        baseOptions: { modelAssetPath: HAND_MODEL },
        runningMode: "VIDEO",
        numHands: 2,
        minHandDetectionConfidence: 0.42,
        minHandPresenceConfidence: 0.4,
        minTrackingConfidence: 0.4,
      });
      postMessage({ type: "ready", model: "hand" });
    } catch (error) {
      postMessage({ type: "model-error", model: "hand", message: String(error) });
    }
    detailsReady = true;
    postMessage({ type: "ready", model: "details" });
  } catch (error) {
    postMessage({ type: "fatal", message: String(error?.stack || error) });
  }
}

async function detectFrame(message) {
  const startedAt = performance.now();
  const result = { type: "result", timestamp: message.timestamp, pose: null, face: undefined, hands: undefined };
  try {
    await ensureMode("pose", "VIDEO");
    const pose = models.pose.detectForVideo(message.bitmap, message.timestamp);
    result.pose = cloneLandmarks(pose.landmarks);

    if (detailsReady && detailTurn % 2 === 0 && models.hand) {
      await ensureMode("hand", "VIDEO");
      const hands = models.hand.detectForVideo(message.bitmap, message.timestamp);
      result.hands = {
        landmarks: cloneLandmarks(hands.landmarks),
        worldLandmarks: cloneLandmarks(hands.worldLandmarks),
        handedness: cloneCategories(hands.handedness),
      };
    } else if (detailsReady && models.face) {
      await ensureMode("face", "VIDEO");
      const face = models.face.detectForVideo(message.bitmap, message.timestamp);
      result.face = {
        faceLandmarks: cloneLandmarks(face.faceLandmarks),
        faceBlendshapes: (face.faceBlendshapes ?? []).map((shapes) => ({
          categories: cloneCategories([shapes.categories])[0],
        })),
      };
    }
    detailTurn += 1;
    result.inferenceMs = performance.now() - startedAt;
    postMessage(result);
  } catch (error) {
    postMessage({ type: "frame-error", message: String(error), timestamp: message.timestamp });
  } finally {
    message.bitmap.close();
  }
}

async function detectImage(message) {
  const startedAt = performance.now();
  const result = { type: "result", timestamp: message.timestamp, pose: null, face: undefined, hands: undefined };
  try {
    await ensureMode("pose", "IMAGE");
    result.pose = cloneLandmarks(models.pose.detect(message.bitmap).landmarks);
    if (detailsReady && models.face) {
      await ensureMode("face", "IMAGE");
      const face = models.face.detect(message.bitmap);
      result.face = {
        faceLandmarks: cloneLandmarks(face.faceLandmarks),
        faceBlendshapes: (face.faceBlendshapes ?? []).map((shapes) => ({
          categories: cloneCategories([shapes.categories])[0],
        })),
      };
    }
    if (detailsReady && models.hand) {
      await ensureMode("hand", "IMAGE");
      const hands = models.hand.detect(message.bitmap);
      result.hands = {
        landmarks: cloneLandmarks(hands.landmarks),
        worldLandmarks: cloneLandmarks(hands.worldLandmarks),
        handedness: cloneCategories(hands.handedness),
      };
    }
    result.inferenceMs = performance.now() - startedAt;
    postMessage(result);
  } catch (error) {
    postMessage({ type: "frame-error", message: String(error), timestamp: message.timestamp });
  } finally {
    message.bitmap.close();
  }
}

self.addEventListener("message", (event) => {
  const message = event.data;
  if (message.type === "init") initialize();
  else if (message.type === "mode") desiredMode = message.mode;
  else if (message.type === "frame" && models.pose) detectFrame(message);
  else if (message.type === "image" && models.pose) detectImage(message);
  else if (message.type === "close") {
    Object.values(models).forEach((model) => model?.close());
    self.close();
  }
});
