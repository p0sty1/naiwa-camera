import "./style.css";
import { Avatar3D } from "./avatar3d.js";
import { LandmarkStabilizer, measureHandGesture } from "./tracking.js";

const MEDIAPIPE_MODULE = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/+esm";
const MEDIAPIPE_WASM = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/wasm";
const POSE_MODEL = "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task";
const FACE_MODEL = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";
const HAND_MODEL = "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";

const video = document.querySelector("#camera");
const uploadedPhoto = document.querySelector("#uploaded-photo");
const canvas = document.querySelector("#stage");
const ctx = canvas.getContext("2d", { alpha: false });
const avatarCanvas = document.querySelector("#avatar-stage");
const avatar3D = new Avatar3D(avatarCanvas);
const welcomeOverlay = document.querySelector("#welcome-overlay");
const startButton = document.querySelector("#start-button");
const uploadInput = document.querySelector("#upload-input");
const welcomeUpload = document.querySelector("#welcome-upload");
const shutter = document.querySelector("#shutter");
const flipButton = document.querySelector("#flip-camera");
const flipLabel = document.querySelector("#flip-label");
const statusPill = document.querySelector("#status-pill");
const statusText = document.querySelector("#status-text");
const bodyGuide = document.querySelector("#body-guide");
const resultOverlay = document.querySelector("#result-overlay");
const resultImage = document.querySelector("#result-image");
const saveButton = document.querySelector("#save-button");
const retakeButton = document.querySelector("#retake-button");
const closeResult = document.querySelector("#close-result");
const toast = document.querySelector("#toast");
const privacyDialog = document.querySelector("#privacy-dialog");

const frog = new Image();
frog.src = `${import.meta.env.BASE_URL}assets/naiwa.png`;
const poseStabilizer = new LandmarkStabilizer({ minCutoff: 1.0, beta: 0.045 });
const handStabilizers = new Map();

const state = {
  stream: null,
  facingMode: "user",
  sourceMode: "camera",
  poseLandmarker: null,
  faceLandmarker: null,
  handLandmarker: null,
  landmarkerMode: "VIDEO",
  modelPromise: null,
  detailPromise: null,
  modelFailed: false,
  latestPose: null,
  latestFace: null,
  latestHands: [],
  smoothPose: null,
  latestPoseAt: 0,
  latestFaceAt: 0,
  latestHandsAt: 0,
  lastVideoTime: -1,
  lastDetectionAt: 0,
  lastFaceDetectionAt: 0,
  lastFaceVideoTime: -1,
  lastHandDetectionAt: 0,
  lastHandVideoTime: -1,
  detecting: false,
  detectingFace: false,
  detectingHands: false,
  trackerBackend: "local",
  trackerWorker: null,
  workerReady: false,
  workerBusy: false,
  workerResolve: null,
  workerReject: null,
  pendingImageRefresh: false,
  animationId: 0,
  effect: "soft",
  captureUrl: null,
  uploadUrl: null,
  lastCenter: null,
  motion: 0,
  started: false,
};

const EFFECTS = {
  soft: { breathe: 0.008, wobble: 0.012, squash: 0.012, speed: 0.0023 },
  jelly: { breathe: 0.015, wobble: 0.025, squash: 0.032, speed: 0.0042 },
  wild: { breathe: 0.025, wobble: 0.055, squash: 0.065, speed: 0.0075 },
};

function setStatus(message, type = "") {
  statusText.textContent = message;
  statusPill.className = `status-pill ${type}`.trim();
}

function showToast(message) {
  toast.textContent = message;
  toast.classList.add("show");
  window.clearTimeout(showToast.timeout);
  showToast.timeout = window.setTimeout(() => toast.classList.remove("show"), 1800);
}

function dismissWelcome() {
  welcomeOverlay.classList.add("dismissed");
}

function resizeCanvas() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const rect = canvas.getBoundingClientRect();
  const width = Math.round(rect.width * dpr);
  const height = Math.round(rect.height * dpr);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
}

async function alignDetailMode(model) {
  if (state.landmarkerMode !== "VIDEO") {
    await model.setOptions({ runningMode: state.landmarkerMode });
  }
  return model;
}

function detectCurrentImageDetails() {
  if (state.sourceMode !== "image" || !uploadedPhoto.complete || !uploadedPhoto.naturalWidth) return;
  if (state.faceLandmarker) acceptFaceResult(state.faceLandmarker.detect(uploadedPhoto));
  if (state.handLandmarker) acceptHandResult(state.handLandmarker.detect(uploadedPhoto));
}

async function loadDetailModels(vision, FaceLandmarker, HandLandmarker) {
  try {
    try {
      state.faceLandmarker = await FaceLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: FACE_MODEL, delegate: "GPU" },
        runningMode: "VIDEO",
        numFaces: 1,
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: true,
        minFaceDetectionConfidence: 0.45,
        minFacePresenceConfidence: 0.45,
        minTrackingConfidence: 0.45,
      });
    } catch (gpuError) {
      console.warn("GPU face tracking unavailable, retrying on CPU", gpuError);
      state.faceLandmarker = await FaceLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: FACE_MODEL, delegate: "CPU" },
        runningMode: "VIDEO",
        numFaces: 1,
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: true,
        minFaceDetectionConfidence: 0.4,
        minFacePresenceConfidence: 0.4,
        minTrackingConfidence: 0.4,
      });
    }
    await alignDetailMode(state.faceLandmarker);
    detectCurrentImageDetails();
  } catch (faceError) {
    console.warn("Face expressions unavailable; continuing with body tracking", faceError);
    state.faceLandmarker = null;
  }

  try {
    try {
      state.handLandmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: HAND_MODEL, delegate: "GPU" },
        runningMode: "VIDEO",
        numHands: 2,
        minHandDetectionConfidence: 0.45,
        minHandPresenceConfidence: 0.42,
        minTrackingConfidence: 0.42,
      });
    } catch (gpuError) {
      console.warn("GPU hand tracking unavailable, retrying on CPU", gpuError);
      state.handLandmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: HAND_MODEL, delegate: "CPU" },
        runningMode: "VIDEO",
        numHands: 2,
        minHandDetectionConfidence: 0.4,
        minHandPresenceConfidence: 0.38,
        minTrackingConfidence: 0.38,
      });
    }
    await alignDetailMode(state.handLandmarker);
    detectCurrentImageDetails();
  } catch (handError) {
    console.warn("Detailed hand tracking unavailable; continuing with pose wrists", handError);
    state.handLandmarker = null;
  }
}

function handleWorkerMessage(event) {
  const message = event.data;
  if (message.type === "ready") {
    if (message.model === "pose") {
      state.workerReady = true;
      state.modelFailed = false;
      state.landmarkerMode = "VIDEO";
      state.workerResolve?.(true);
      state.workerResolve = null;
      state.workerReject = null;
      setStatus("对准脸和双肩", "warn");
    } else if (message.model === "details" && state.sourceMode === "image") {
      state.pendingImageRefresh = true;
      detectUploadedImageWorker();
    }
    return;
  }
  if (message.type === "result") {
    const receivedAt = performance.now();
    if (message.pose !== undefined) acceptPoseResult({ landmarks: message.pose }, receivedAt);
    if (message.face !== undefined) acceptFaceResult(message.face);
    if (message.hands !== undefined) acceptHandResult(message.hands, receivedAt);
    avatarCanvas.dataset.inferenceMs = Number(message.inferenceMs ?? 0).toFixed(1);
    state.workerBusy = false;
    if (state.pendingImageRefresh && state.sourceMode === "image") {
      state.pendingImageRefresh = false;
      detectUploadedImageWorker();
    }
    return;
  }
  if (message.type === "frame-error") {
    console.warn("Tracking worker skipped a frame", message.message);
    state.workerBusy = false;
    return;
  }
  if (message.type === "model-error") {
    console.warn(`${message.model} tracking unavailable`, message.message);
    return;
  }
  if (message.type === "fatal") {
    const error = new Error(message.message);
    state.workerReject?.(error);
    state.workerReject = null;
    state.workerResolve = null;
    state.workerBusy = false;
  }
}

function initializeTrackingWorker() {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./tracker.worker.js", import.meta.url));
    state.trackerWorker = worker;
    state.trackerBackend = "worker";
    avatarCanvas.dataset.trackerBackend = "worker";
    state.workerResolve = resolve;
    state.workerReject = reject;
    worker.addEventListener("message", handleWorkerMessage);
    worker.addEventListener("error", (event) => reject(event.error ?? new Error(event.message)));
    worker.postMessage({ type: "init" });
  });
}

async function detectUploadedImageWorker() {
  if (!state.workerReady || state.workerBusy || state.sourceMode !== "image") {
    if (state.workerBusy && state.sourceMode === "image") state.pendingImageRefresh = true;
    return;
  }
  state.workerBusy = true;
  try {
    const bitmap = await createImageBitmap(uploadedPhoto);
    state.trackerWorker.postMessage({ type: "image", bitmap, timestamp: performance.now() }, [bitmap]);
  } catch (error) {
    state.workerBusy = false;
    console.warn("Could not prepare uploaded image for tracking", error);
  }
}

async function detectVideoWorker(now) {
  if (!state.workerReady || state.workerBusy || video.readyState < 2) return;
  if (video.currentTime === state.lastVideoTime || now - state.lastDetectionAt < 33) return;
  state.workerBusy = true;
  state.lastVideoTime = video.currentTime;
  state.lastDetectionAt = now;
  try {
    const bitmap = await createImageBitmap(video);
    state.trackerWorker.postMessage({ type: "frame", bitmap, timestamp: now }, [bitmap]);
  } catch (error) {
    state.workerBusy = false;
    console.warn("Could not prepare camera frame for tracking", error);
  }
}

async function loadModel() {
  if (state.workerReady) return true;
  if (state.poseLandmarker) return state.poseLandmarker;
  if (state.modelPromise) return state.modelPromise;

  setStatus("正在叫醒奶蛙…", "warn");
  state.modelPromise = (async () => {
    try {
      if ("Worker" in window && "createImageBitmap" in window) {
        try {
          return await initializeTrackingWorker();
        } catch (workerError) {
          console.warn("Tracking worker unavailable, using main-thread fallback", workerError);
          state.trackerWorker?.terminate();
          state.trackerWorker = null;
          state.trackerBackend = "local";
          avatarCanvas.dataset.trackerBackend = "local";
        }
      }
      const {
        FilesetResolver,
        PoseLandmarker,
        FaceLandmarker,
        HandLandmarker,
      } = await import(/* @vite-ignore */ MEDIAPIPE_MODULE);
      const vision = await FilesetResolver.forVisionTasks(MEDIAPIPE_WASM);
      try {
        state.poseLandmarker = await PoseLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath: POSE_MODEL, delegate: "GPU" },
          runningMode: "VIDEO",
          numPoses: 1,
          minPoseDetectionConfidence: 0.55,
          minPosePresenceConfidence: 0.5,
          minTrackingConfidence: 0.5,
        });
      } catch (gpuError) {
        console.warn("GPU pose tracking unavailable, retrying on CPU", gpuError);
        state.poseLandmarker = await PoseLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath: POSE_MODEL, delegate: "CPU" },
          runningMode: "VIDEO",
          numPoses: 1,
          minPoseDetectionConfidence: 0.5,
          minPosePresenceConfidence: 0.5,
          minTrackingConfidence: 0.45,
        });
      }

      state.landmarkerMode = "VIDEO";
      state.modelFailed = false;
      setStatus("对准脸和双肩", "warn");
      state.detailPromise ??= loadDetailModels(vision, FaceLandmarker, HandLandmarker);
      return state.poseLandmarker;
    } catch (error) {
      state.modelFailed = true;
      state.modelPromise = null;
      console.error(error);
      setStatus("追踪加载失败，仍可定点拍照", "warn");
      showToast("网络没加载出人体追踪，已切到定点模式");
      return null;
    }
  })();
  return state.modelPromise;
}

async function setLandmarkerMode(mode) {
  if (state.trackerBackend === "worker" && state.trackerWorker) {
    state.landmarkerMode = mode;
    state.trackerWorker.postMessage({ type: "mode", mode });
    return;
  }
  if (!state.poseLandmarker || state.landmarkerMode === mode) return;
  await Promise.all([
    state.poseLandmarker.setOptions({ runningMode: mode }),
    state.faceLandmarker?.setOptions({ runningMode: mode }),
    state.handLandmarker?.setOptions({ runningMode: mode }),
  ]);
  state.landmarkerMode = mode;
}

async function stopCamera() {
  if (state.stream) {
    state.stream.getTracks().forEach((track) => track.stop());
    state.stream = null;
  }
  video.srcObject = null;
}

async function startCamera() {
  state.started = true;
  state.sourceMode = "camera";
  state.latestPose = null;
  state.latestFace = null;
  state.latestHands = [];
  state.smoothPose = null;
  state.lastVideoTime = -1;
  state.lastFaceVideoTime = -1;
  state.lastHandVideoTime = -1;
  poseStabilizer.reset();
  handStabilizers.clear();
  flipLabel.textContent = "翻转";
  dismissWelcome();
  setStatus("正在打开相机…", "warn");

  try {
    await stopCamera();
    state.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: state.facingMode },
        width: { ideal: 1280 },
        height: { ideal: 1920 },
      },
    });
    video.srcObject = state.stream;
    await video.play();
    await setLandmarkerMode("VIDEO");
    setStatus("对准脸和双肩", "warn");
    loadModel();
  } catch (error) {
    console.error(error);
    setStatus("相机没打开", "warn");
    showToast("请允许相机权限，或从相册选一张照片");
  }
}

function clearUploadUrl() {
  if (state.uploadUrl) URL.revokeObjectURL(state.uploadUrl);
  state.uploadUrl = null;
}

async function useUploadedFile(file) {
  if (!file || !file.type.startsWith("image/")) return;
  state.started = true;
  dismissWelcome();
  await stopCamera();
  clearUploadUrl();
  state.uploadUrl = URL.createObjectURL(file);
  uploadedPhoto.src = state.uploadUrl;
  await uploadedPhoto.decode();
  state.sourceMode = "image";
  state.latestPose = null;
  state.latestFace = null;
  state.latestHands = [];
  state.smoothPose = null;
  poseStabilizer.reset();
  handStabilizers.clear();
  flipLabel.textContent = "相机";
  setStatus("正在识别照片…", "warn");

  const model = await loadModel();
  if (model) {
    try {
      await setLandmarkerMode("IMAGE");
      if (state.trackerBackend === "worker") {
        await detectUploadedImageWorker();
      } else {
        const result = model.detect(uploadedPhoto);
        acceptPoseResult(result);
        if (state.faceLandmarker) acceptFaceResult(state.faceLandmarker.detect(uploadedPhoto));
        if (state.handLandmarker) acceptHandResult(state.handLandmarker.detect(uploadedPhoto));
        if (!state.latestPose) setStatus("没看清人，换张全身照试试", "warn");
      }
    } catch (error) {
      console.error(error);
      state.modelFailed = true;
      setStatus("识别失败，已用定点模式", "warn");
    }
  }
}

function smoothLandmarks(landmarks, timestamp = performance.now()) {
  state.smoothPose = poseStabilizer.filter(landmarks, timestamp);
  return state.smoothPose;
}

function acceptPoseResult(result, timestamp = performance.now()) {
  if (result?.landmarks?.[0]) {
    state.latestPose = smoothLandmarks(result.landmarks[0], timestamp);
    state.latestPoseAt = timestamp;
  } else if (state.sourceMode === "image") {
    state.latestPose = null;
    state.smoothPose = null;
  }
}

function acceptFaceResult(result) {
  const landmarks = result?.faceLandmarks?.[0];
  const categories = result?.faceBlendshapes?.[0]?.categories ?? [];
  if (!landmarks) {
    state.latestFace = null;
    return;
  }

  state.latestFace = {
    landmarks,
    blendShapes: Object.fromEntries(
      categories.map((category) => [category.categoryName || category.displayName, category.score]),
    ),
    matrix: result?.facialTransformationMatrixes?.[0] ?? null,
  };
  state.latestFaceAt = performance.now();
}

function acceptHandResult(result, timestamp = performance.now()) {
  const landmarks = result?.landmarks ?? [];
  if (!landmarks.length) {
    if (state.sourceMode === "image") state.latestHands = [];
    avatarCanvas.dataset.detectedHands = "0";
    return;
  }

  state.latestHands = landmarks.map((handLandmarks, index) => {
    const handedness = result?.handedness?.[index]?.[0];
    const label = handedness?.categoryName || handedness?.displayName || `Hand${index}`;
    const key = `${label}:${index}`;
    if (!handStabilizers.has(key)) {
      handStabilizers.set(key, new LandmarkStabilizer({ minCutoff: 1.18, beta: 0.065 }));
    }
    const filtered = handStabilizers.get(key).filter(handLandmarks, timestamp, () => handedness?.score ?? 0.8);
    return {
      label,
      score: handedness?.score ?? 0.7,
      landmarks: filtered,
      worldLandmarks: result?.worldLandmarks?.[index] ?? [],
      gesture: measureHandGesture(filtered),
    };
  });
  state.latestHandsAt = timestamp;
  avatarCanvas.dataset.detectedHands = String(state.latestHands.length);
}

function getSource() {
  return state.sourceMode === "camera" ? video : uploadedPhoto;
}

function getSourceSize(source) {
  if (source === video) return { width: video.videoWidth, height: video.videoHeight };
  return { width: uploadedPhoto.naturalWidth, height: uploadedPhoto.naturalHeight };
}

function drawCover(source) {
  const { width: sourceWidth, height: sourceHeight } = getSourceSize(source);
  if (!sourceWidth || !sourceHeight) return null;
  const scale = Math.max(canvas.width / sourceWidth, canvas.height / sourceHeight);
  const width = sourceWidth * scale;
  const height = sourceHeight * scale;
  const x = (canvas.width - width) / 2;
  const y = (canvas.height - height) / 2;
  const mirrored = state.sourceMode === "camera" && state.facingMode === "user";

  ctx.save();
  if (mirrored) {
    ctx.translate(canvas.width, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(source, x, y, width, height);
  ctx.restore();

  return { sourceWidth, sourceHeight, scale, x, y, mirrored };
}

function mapLandmark(point, transform) {
  let x = transform.x + point.x * transform.sourceWidth * transform.scale;
  if (transform.mirrored) x = canvas.width - x;
  return {
    x,
    y: transform.y + point.y * transform.sourceHeight * transform.scale,
    z: point.z ?? 0,
    visibility: point.visibility ?? 1,
  };
}

function mapHands(hands, transform, posePoints) {
  const candidates = (hands ?? []).map((hand, index) => ({
    ...hand,
    index,
    landmarks: hand.landmarks.map((point) => mapLandmark(point, transform)),
  }));
  const wrists = { Left: posePoints[15], Right: posePoints[16] };
  const choices = candidates.flatMap((hand) => ["Left", "Right"].map((side) => ({
    hand,
    side,
    distance: distance(hand.landmarks[0], wrists[side]),
  }))).sort((a, b) => a.distance - b.distance);
  const assignedHands = new Set();
  const assignedSides = new Set();
  const output = [];

  for (const choice of choices) {
    if (assignedHands.has(choice.hand.index) || assignedSides.has(choice.side)) continue;
    assignedHands.add(choice.hand.index);
    assignedSides.add(choice.side);
    const wristDepth = wrists[choice.side]?.z ?? 0;
    output.push({
      ...choice.hand,
      side: choice.side,
      landmarks: choice.hand.landmarks.map((point) => ({
        ...point,
        z: wristDepth + (point.z ?? 0),
      })),
    });
  }
  return output;
}

function averagePoint(a, b) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function estimateBody(pose, transform, hands = []) {
  const points = pose.map((point) => mapLandmark(point, transform));
  const visible = points.filter((point, index) => index < 29 && point.visibility > 0.28);
  if (visible.length < 6) return null;

  const leftShoulder = points[11];
  const rightShoulder = points[12];
  const leftHip = points[23];
  const rightHip = points[24];
  const leftKnee = points[25];
  const rightKnee = points[26];
  const leftAnkle = points[27];
  const rightAnkle = points[28];
  const nose = points[0];
  const shouldersOk = leftShoulder.visibility > 0.28 && rightShoulder.visibility > 0.28;
  if (!shouldersOk) return null;

  const shoulderCenter = averagePoint(leftShoulder, rightShoulder);
  const shoulderSpan = distance(leftShoulder, rightShoulder);
  if (shoulderSpan < canvas.width * 0.055) return null;

  const hipsVisible = leftHip.visibility > 0.27 && rightHip.visibility > 0.27;
  const kneesVisible = leftKnee.visibility > 0.3 && rightKnee.visibility > 0.3;
  const anklesVisible = leftAnkle.visibility > 0.32 && rightAnkle.visibility > 0.32;
  const measuredHipCenter = hipsVisible ? averagePoint(leftHip, rightHip) : null;
  const inferredTorsoLength = shoulderSpan * 1.28;
  const measuredTorsoLength = measuredHipCenter ? distance(shoulderCenter, measuredHipCenter) : inferredTorsoLength;
  const torsoLength = Math.min(
    Math.max(measuredTorsoLength, shoulderSpan * 0.9),
    shoulderSpan * 1.75,
  );
  const hipCenter = measuredHipCenter ?? {
    x: shoulderCenter.x,
    y: shoulderCenter.y + torsoLength,
  };

  // Pose Landmarker does not return the crown, so estimate it from the face and
  // shoulder scale. This is enough to anchor a stable upper-body replacement.
  const visibleFace = points.slice(0, 11).filter((point) => point.visibility > 0.28);
  const faceTop = visibleFace.length ? Math.min(...visibleFace.map((point) => point.y)) : shoulderCenter.y - shoulderSpan * 0.42;
  const top = Math.min(
    faceTop - shoulderSpan * 0.22,
    nose.visibility > 0.28 ? nose.y - shoulderSpan * 0.43 : shoulderCenter.y - shoulderSpan * 0.72,
  );

  let mode = "half";
  let bottom;
  if (anklesVisible) {
    mode = "full";
    bottom = Math.max(leftAnkle.y, rightAnkle.y) + torsoLength * 0.12;
  } else if (kneesVisible) {
    mode = "three-quarter";
    bottom = Math.max(leftKnee.y, rightKnee.y) + torsoLength * 1.18;
  } else if (hipsVisible) {
    mode = "three-quarter";
    bottom = hipCenter.y + torsoLength * 2.08;
  } else {
    // Half-body mode: synthesize the unseen belly and legs below the frame. The
    // character remains live and naturally continues off-screen.
    bottom = shoulderCenter.y + torsoLength * 3.02;
  }

  const bodyHeight = Math.max(bottom - top, shoulderSpan * 3.55);
  const centerX = hipsVisible
    ? shoulderCenter.x * 0.38 + hipCenter.x * 0.62
    : shoulderCenter.x;
  const minX = Math.min(...visible.map((p) => p.x));
  const maxX = Math.max(...visible.map((p) => p.x));
  let shoulderAngle = Math.atan2(rightShoulder.y - leftShoulder.y, rightShoulder.x - leftShoulder.x);
  // MediaPipe labels anatomical left/right, so an unmirrored front view can point
  // the shoulder vector backwards. Keep only the natural torso tilt.
  if (shoulderAngle > Math.PI / 2) shoulderAngle -= Math.PI;
  if (shoulderAngle < -Math.PI / 2) shoulderAngle += Math.PI;

  const currentCenter = { x: centerX, y: (top + bottom) / 2 };
  if (state.lastCenter) {
    const delta = distance(currentCenter, state.lastCenter) / Math.max(bodyHeight, 1);
    state.motion = state.motion * 0.78 + Math.min(delta * 5, 0.25) * 0.22;
  }
  state.lastCenter = currentCenter;

  return {
    x: centerX,
    y: (top + bottom) / 2,
    height: bodyHeight,
    shoulderSpan,
    visibleWidth: Math.max(maxX - minX, shoulderSpan * 1.08),
    angle: shoulderAngle,
    mode,
    points,
    hands: mapHands(hands, transform, points),
    motion: state.motion,
  };
}

function drawFrog(body, now, fallback = false) {
  if (!frog.complete || !frog.naturalWidth) return;
  const effect = EFFECTS[state.effect];
  const motionBoost = fallback ? 0 : state.motion;
  const phase = now * effect.speed;
  const breath = Math.sin(phase) * effect.breathe;
  const wobble = Math.sin(phase * 0.72 + 0.8) * effect.wobble + motionBoost * 0.16;
  const squash = Math.sin(phase * 1.35) * effect.squash + motionBoost * 0.2;

  let targetHeight = body.height * 1.13;
  let targetWidth = targetHeight * 0.59;
  targetWidth = Math.max(targetWidth, body.shoulderSpan * 2.28, body.visibleWidth * 0.84);
  targetWidth = Math.min(targetWidth, targetHeight * 0.82);
  targetHeight *= 1 - squash * 0.38;
  targetWidth *= 1 + breath + squash;

  // Generated source has a flat transparent border; crop to the visible mascot.
  const sx = frog.naturalWidth * 0.105;
  const sy = frog.naturalHeight * 0.07;
  const sw = frog.naturalWidth * 0.79;
  const sh = frog.naturalHeight * 0.87;

  ctx.save();
  ctx.translate(body.x, body.y + Math.sin(phase * 1.1) * targetHeight * 0.004);
  ctx.rotate((fallback ? 0 : body.angle * 0.32) + wobble);
  ctx.globalAlpha = 0.98;
  ctx.shadowColor = "rgba(33, 29, 4, 0.42)";
  ctx.shadowBlur = targetWidth * 0.055;
  ctx.shadowOffsetY = targetHeight * 0.018;
  ctx.drawImage(frog, sx, sy, sw, sh, -targetWidth / 2, -targetHeight / 2, targetWidth, targetHeight);
  ctx.restore();

  if (state.effect !== "soft") {
    ctx.save();
    ctx.globalCompositeOperation = "screen";
    ctx.globalAlpha = state.effect === "wild" ? 0.14 : 0.07;
    const glow = ctx.createRadialGradient(body.x, body.y, 0, body.x, body.y, targetWidth * 0.65);
    glow.addColorStop(0, "rgba(255,231,82,0.8)");
    glow.addColorStop(1, "rgba(255,231,82,0)");
    ctx.fillStyle = glow;
    ctx.fillRect(body.x - targetWidth, body.y - targetHeight / 2, targetWidth * 2, targetHeight);
    ctx.restore();
  }
}

function drawEmptyStage(now) {
  const gradient = ctx.createRadialGradient(canvas.width * 0.5, canvas.height * 0.38, 0, canvas.width * 0.5, canvas.height * 0.38, canvas.height * 0.65);
  gradient.addColorStop(0, "#333421");
  gradient.addColorStop(1, "#15160f");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  drawFrog({
    x: canvas.width / 2,
    y: canvas.height * 0.48,
    height: canvas.height * 0.62,
    shoulderSpan: canvas.width * 0.19,
    visibleWidth: canvas.width * 0.5,
    angle: 0,
  }, now, true);
}

function renderFrame(now = performance.now()) {
  resizeCanvas();
  const source = getSource();
  const sourceReady = state.sourceMode === "camera"
    ? video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
    : uploadedPhoto.complete && uploadedPhoto.naturalWidth > 0;

  let transform = null;
  if (sourceReady) transform = drawCover(source);
  else {
    avatar3D.clear();
    drawEmptyStage(now);
  }

  if (transform) {
    const poseFresh = state.latestPose && (state.sourceMode === "image" || now - state.latestPoseAt < 1800);
    const handsFresh = state.latestHands.length
      && (state.sourceMode === "image" || now - state.latestHandsAt < 2200);
    const body = poseFresh ? estimateBody(
      state.latestPose,
      transform,
      handsFresh ? state.latestHands : [],
    ) : null;
    if (body) {
      avatarCanvas.dataset.hands = String(body.hands?.length ?? 0);
      avatarCanvas.dataset.centerX = body.x.toFixed(2);
      avatarCanvas.dataset.centerY = body.y.toFixed(2);
      const faceFresh = state.latestFace && (state.sourceMode === "image" || now - state.latestFaceAt < 800);
      const rendered3D = avatar3D.render(
        body,
        faceFresh ? state.latestFace : null,
        now,
        canvas.width,
        canvas.height,
      );
      if (!rendered3D) drawFrog(body, now);
      bodyGuide.classList.add("found");
      if (body.mode === "full") setStatus("实时 · 全身奶蛙", "ready");
      else if (body.mode === "three-quarter") setStatus("实时 · 自动补全腿", "ready");
      else setStatus("实时 · 半身奶蛙", "ready");
    } else {
      avatarCanvas.dataset.hands = "0";
      avatar3D.clear();
      bodyGuide.classList.remove("found");
      if (state.modelFailed) {
        const fallbackHeight = canvas.height * 0.67;
        drawFrog({
          x: canvas.width / 2,
          y: canvas.height * 0.49,
          height: fallbackHeight,
          shoulderSpan: canvas.width * 0.2,
          visibleWidth: canvas.width * 0.48,
          angle: 0,
        }, now, true);
      } else if (state.started && (state.poseLandmarker || state.workerReady)) {
        setStatus("让我看看脸和双肩", "warn");
      }
    }
  }

  if (state.sourceMode === "camera") {
    if (state.trackerBackend === "worker") detectVideoWorker(now);
    else {
      detectVideoPose(now);
      detectVideoFace(now);
      detectVideoHands(now);
    }
  }
  state.animationId = requestAnimationFrame(renderFrame);
}

async function detectVideoPose(now) {
  if (!state.poseLandmarker || state.landmarkerMode !== "VIDEO" || state.detecting || video.readyState < 2) return;
  if (video.currentTime === state.lastVideoTime || now - state.lastDetectionAt < 33) return;
  state.detecting = true;
  state.lastVideoTime = video.currentTime;
  state.lastDetectionAt = now;
  try {
    const result = state.poseLandmarker.detectForVideo(video, now);
    acceptPoseResult(result, now);
  } catch (error) {
    console.warn("Pose frame skipped", error);
  } finally {
    state.detecting = false;
  }
}

async function detectVideoHands(now) {
  if (!state.handLandmarker || state.landmarkerMode !== "VIDEO" || state.detectingHands || video.readyState < 2) return;
  if (video.currentTime === state.lastHandVideoTime || now - state.lastHandDetectionAt < 66) return;
  state.detectingHands = true;
  state.lastHandVideoTime = video.currentTime;
  state.lastHandDetectionAt = now;
  try {
    acceptHandResult(state.handLandmarker.detectForVideo(video, now), now);
  } catch (error) {
    console.warn("Hand frame skipped", error);
  } finally {
    state.detectingHands = false;
  }
}

async function detectVideoFace(now) {
  if (!state.faceLandmarker || state.landmarkerMode !== "VIDEO" || state.detectingFace || video.readyState < 2) return;
  if (video.currentTime === state.lastFaceVideoTime || now - state.lastFaceDetectionAt < 50) return;
  state.detectingFace = true;
  state.lastFaceVideoTime = video.currentTime;
  state.lastFaceDetectionAt = now;
  try {
    acceptFaceResult(state.faceLandmarker.detectForVideo(video, now));
  } catch (error) {
    console.warn("Face frame skipped", error);
  } finally {
    state.detectingFace = false;
  }
}

function capturePhoto() {
  if (!state.started) {
    showToast("先打开相机呀");
    return;
  }
  shutter.animate(
    [{ transform: "scale(1)" }, { transform: "scale(.9)" }, { transform: "scale(1)" }],
    { duration: 180, easing: "ease-out" },
  );

  avatar3D.compositeInto(ctx, canvas.width, canvas.height);
  canvas.toBlob((blob) => {
    if (!blob) return;
    if (state.captureUrl) URL.revokeObjectURL(state.captureUrl);
    state.captureUrl = URL.createObjectURL(blob);
    resultImage.src = state.captureUrl;
    resultOverlay.hidden = false;
  }, "image/jpeg", 0.94);
}

function closeResultOverlay() {
  resultOverlay.hidden = true;
}

async function savePhoto() {
  if (!state.captureUrl) return;
  try {
    const response = await fetch(state.captureUrl);
    const blob = await response.blob();
    const file = new File([blob], `奶蛙相机-${Date.now()}.jpg`, { type: "image/jpeg" });
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: "奶蛙相机", text: "我整只变奶蛙了" });
      return;
    }
  } catch (error) {
    if (error?.name === "AbortError") return;
    console.warn("Share unavailable, downloading instead", error);
  }

  const link = document.createElement("a");
  link.href = state.captureUrl;
  link.download = `奶蛙相机-${Date.now()}.jpg`;
  link.click();
  showToast("成片保存啦");
}

startButton.addEventListener("click", startCamera);
shutter.addEventListener("click", capturePhoto);
retakeButton.addEventListener("click", closeResultOverlay);
closeResult.addEventListener("click", closeResultOverlay);
saveButton.addEventListener("click", savePhoto);

uploadInput.addEventListener("change", (event) => useUploadedFile(event.target.files?.[0]));
welcomeUpload.addEventListener("change", (event) => useUploadedFile(event.target.files?.[0]));

flipButton.addEventListener("click", async () => {
  if (state.sourceMode === "image") {
    state.facingMode = "user";
    await startCamera();
    return;
  }
  state.facingMode = state.facingMode === "user" ? "environment" : "user";
  await startCamera();
});

document.querySelectorAll(".effect-chip").forEach((button) => {
  button.addEventListener("click", () => {
    document.querySelectorAll(".effect-chip").forEach((chip) => chip.classList.remove("active"));
    button.classList.add("active");
    state.effect = button.dataset.effect;
    showToast(button.textContent);
  });
});

document.querySelector("#privacy-button").addEventListener("click", () => privacyDialog.showModal());
document.querySelector("#close-privacy").addEventListener("click", () => privacyDialog.close());
document.querySelector("#privacy-ok").addEventListener("click", () => privacyDialog.close());

window.addEventListener("resize", resizeCanvas, { passive: true });
window.addEventListener("orientationchange", () => window.setTimeout(resizeCanvas, 180));
window.addEventListener("beforeunload", () => {
  stopCamera();
  clearUploadUrl();
  if (state.captureUrl) URL.revokeObjectURL(state.captureUrl);
  state.poseLandmarker?.close();
  state.faceLandmarker?.close();
  state.handLandmarker?.close();
  state.trackerWorker?.postMessage({ type: "close" });
  avatar3D.dispose();
});

frog.addEventListener("load", () => renderFrame());
frog.addEventListener("error", () => {
  console.error("奶蛙角色素材加载失败");
  renderFrame();
});

resizeCanvas();
avatar3D.load(`${import.meta.env.BASE_URL}assets/naiwa-rig.glb`);
// Warm up the tracking runtime before the camera permission tap. This removes
// most of the first-use delay while keeping the camera closed until requested.
window.setTimeout(loadModel, 250);
if (frog.complete) renderFrame();
