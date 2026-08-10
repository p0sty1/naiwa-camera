import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

const FRAME_HEIGHT = 5;

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function normalizeHalfTurn(angle) {
  let value = angle;
  while (value > Math.PI / 2) value -= Math.PI;
  while (value < -Math.PI / 2) value += Math.PI;
  return value;
}

function shortestAngleDelta(from, to) {
  let delta = (to - from) % (Math.PI * 2);
  if (delta > Math.PI) delta -= Math.PI * 2;
  if (delta < -Math.PI) delta += Math.PI * 2;
  return delta;
}

function segmentAngle(start, end) {
  if (!start || !end) return 0;
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (Math.hypot(dx, dy) < 0.001) return 0;
  return Math.atan2(-dy, dx) + Math.PI / 2;
}

function averageDepth(points, indices) {
  const available = indices.map((index) => points[index]).filter(Boolean);
  if (!available.length) return 0;
  return available.reduce((sum, point) => sum + (point.z ?? 0), 0) / available.length;
}

function pointDistance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function solveTwoBoneIK(start, middle, end, lengths, maxBend = 2.7) {
  if (!start || !middle || !end) return null;
  const observedUpper = Math.max(pointDistance(start, middle), 0.001);
  const observedLower = Math.max(pointDistance(middle, end), 0.001);
  const upper = Math.max(lengths?.upper ?? observedUpper, 0.001);
  const lower = Math.max(lengths?.lower ?? observedLower, 0.001);
  const targetDistance = clamp(pointDistance(start, end), Math.abs(upper - lower) + 0.001, upper + lower - 0.001);
  const targetAngle = segmentAngle(start, end);
  const measuredRoot = segmentAngle(start, middle);
  const measuredChild = segmentAngle(middle, end);
  const measuredBend = shortestAngleDelta(measuredRoot, measuredChild);
  const bendSign = Math.sign(measuredBend) || 1;
  const rootOffset = Math.acos(clamp(
    (upper ** 2 + targetDistance ** 2 - lower ** 2) / (2 * upper * targetDistance),
    -1,
    1,
  ));
  const bend = Math.acos(clamp(
    (targetDistance ** 2 - upper ** 2 - lower ** 2) / (2 * upper * lower),
    -1,
    1,
  ));
  return {
    root: targetAngle - bendSign * rootOffset,
    child: bendSign * clamp(bend, 0.015, maxBend),
    observedUpper,
    observedLower,
  };
}

export class Avatar3D {
  constructor(canvas) {
    this.canvas = canvas;
    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 30);
    this.camera.position.set(0, 0, 10);
    this.camera.lookAt(0, 0, 0);

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: true,
      preserveDrawingBuffer: true,
      powerPreference: "high-performance",
    });
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.9;

    const hemi = new THREE.HemisphereLight(0xfff7d7, 0x53627b, 1.8);
    hemi.name = "AvatarHemisphereLight";
    this.scene.add(hemi);
    const key = new THREE.DirectionalLight(0xffffff, 2.4);
    key.name = "AvatarKeyLight";
    key.position.set(-3.5, 5, 7);
    this.scene.add(key);
    const fill = new THREE.DirectionalLight(0xffd86f, 0.8);
    fill.name = "AvatarFillLight";
    fill.position.set(4, 1, 4);
    this.scene.add(fill);

    this.avatar = null;
    this.bones = {};
    this.rest = {};
    this.morphs = new Map();
    this.chainLengths = new Map();
    this.ready = false;
    this.failed = false;
    this.modelHeight = 4.8;
    this.modelCenter = new THREE.Vector3();
    this.width = 0;
    this.height = 0;
    this.frameWidth = FRAME_HEIGHT;
  }

  async load(url) {
    try {
      const gltf = await new GLTFLoader().loadAsync(url);
      this.avatar = gltf.scene.getObjectByName("NaiwaAvatar") ?? gltf.scene;
      this.scene.add(this.avatar);

      this.avatar.traverse((object) => {
        if (object.isBone) {
          this.bones[object.name] = object;
          this.rest[object.name] = {
            position: object.position.clone(),
            quaternion: object.quaternion.clone(),
            rotation: object.rotation.clone(),
          };
        }

        if (object.isMesh) {
          object.frustumCulled = false;
          if (object.material) {
            object.material.depthTest = true;
            object.material.depthWrite = true;
          }

          if (object.morphTargetDictionary && object.morphTargetInfluences) {
            for (const [name, index] of Object.entries(object.morphTargetDictionary)) {
              const controls = this.morphs.get(name) ?? [];
              controls.push({ mesh: object, index });
              this.morphs.set(name, controls);
            }
          }
        }
      });

      const occluder = this.avatar.getObjectByName("BodyOccluderProxy");
      if (occluder?.isMesh) {
        occluder.visible = true;
        occluder.material = occluder.material.clone();
        occluder.material.colorWrite = false;
        occluder.material.depthWrite = true;
        occluder.material.depthTest = true;
        occluder.renderOrder = -2;
      }

      this.avatar.updateMatrixWorld(true);
      const bounds = new THREE.Box3().setFromObject(this.avatar);
      bounds.getCenter(this.modelCenter);
      this.modelHeight = Math.max(bounds.max.y - bounds.min.y, 0.001);
      this.ready = true;
      this.failed = false;
      return true;
    } catch (error) {
      this.failed = true;
      console.error("3D avatar failed to load", error);
      return false;
    }
  }

  resize(width, height) {
    if (!width || !height || (width === this.width && height === this.height)) return;
    this.width = width;
    this.height = height;
    this.frameWidth = FRAME_HEIGHT * (width / height);
    this.camera.left = -this.frameWidth / 2;
    this.camera.right = this.frameWidth / 2;
    this.camera.top = FRAME_HEIGHT / 2;
    this.camera.bottom = -FRAME_HEIGHT / 2;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
  }

  setBoneAngle(name, target, strength = 0.42, min = -Math.PI, max = Math.PI) {
    const bone = this.bones[name];
    if (!bone) return;
    const constrainedTarget = clamp(target, min, max);
    const next = bone.rotation.z + shortestAngleDelta(bone.rotation.z, constrainedTarget) * strength;
    bone.rotation.z = clamp(next, min, max);
  }

  setBoneAxis(name, axis, target, strength = 0.38, min = -Math.PI, max = Math.PI) {
    const bone = this.bones[name];
    if (!bone) return;
    bone.rotation[axis] = clamp(
      THREE.MathUtils.lerp(bone.rotation[axis], clamp(target, min, max), strength),
      min,
      max,
    );
  }

  setBoneDepth(name, target, strength = 0.35) {
    const bone = this.bones[name];
    const rest = this.rest[name];
    if (!bone || !rest) return;
    bone.position.z = THREE.MathUtils.lerp(bone.position.z, rest.position.z + target, strength);
  }

  setMorph(name, value, strength = 0.42) {
    const controls = this.morphs.get(name);
    if (!controls) return;
    const target = clamp(value ?? 0, 0, 1);
    for (const { mesh, index } of controls) {
      mesh.morphTargetInfluences[index] = THREE.MathUtils.lerp(
        mesh.morphTargetInfluences[index] ?? 0,
        target,
        strength,
      );
    }
  }

  driveChain(points, names, indices, torsoDepth, kind = "arm") {
    const [rootName, childName, endName] = names;
    const [startIndex, middleIndex, endIndex] = indices;
    const start = points[startIndex];
    const middle = points[middleIndex];
    const end = points[endIndex];
    if (!start || !middle || !end) return;

    const key = `${rootName}:${childName}`;
    const observed = {
      upper: pointDistance(start, middle),
      lower: pointDistance(middle, end),
    };
    const previous = this.chainLengths.get(key) ?? observed;
    const lengths = {
      upper: THREE.MathUtils.lerp(previous.upper, observed.upper, 0.12),
      lower: THREE.MathUtils.lerp(previous.lower, observed.lower, 0.12),
    };
    this.chainLengths.set(key, lengths);
    const solution = solveTwoBoneIK(start, middle, end, lengths, kind === "leg" ? 2.35 : 2.68);
    if (!solution) return;

    const confidence = clamp(Math.min(
      start.visibility ?? 1,
      middle.visibility ?? 1,
      end.visibility ?? 1,
    ), 0, 1);
    const strength = 0.18 + confidence * 0.34;
    this.setBoneAngle(rootName, solution.root, strength, -2.85, 2.85);
    this.setBoneAngle(childName, solution.child, strength, -2.68, 2.68);

    const depthGain = 2.4;
    const rootDepth = clamp(-(start.z - torsoDepth) * depthGain, -0.9, 1.05);
    const middleDepth = clamp(-(middle.z - start.z) * depthGain, -0.6, 0.65);
    const endDepth = clamp(-(end.z - middle.z) * depthGain, -0.55, 0.6);
    this.setBoneDepth(rootName, rootDepth);
    this.setBoneDepth(childName, middleDepth);
    this.setBoneDepth(endName, endDepth);
  }

  driveHands(hands, points) {
    for (const hand of hands ?? []) {
      const side = hand.side;
      if (side !== "Left" && side !== "Right") continue;
      const poseIndices = side === "Left" ? [13, 15] : [14, 16];
      const elbow = points[poseIndices[0]];
      const wrist = points[poseIndices[1]];
      const palm = hand.landmarks?.[9];
      if (!elbow || !wrist || !palm) continue;

      const forearmAngle = segmentAngle(elbow, wrist);
      const palmAngle = segmentAngle(hand.landmarks[0], palm);
      const wristBend = shortestAngleDelta(forearmAngle, palmAngle);
      const confidence = clamp(hand.score ?? 0.7, 0.2, 1);
      this.setBoneAngle(`${side}Hand`, wristBend, 0.2 + confidence * 0.34, -1.05, 1.05);

      const curl = clamp(hand.gesture?.curl ?? 0, 0, 1);
      const pinch = clamp(hand.gesture?.pinch ?? 0, 0, 1);
      this.setBoneAxis(`${side}Fingers`, "x", -curl * 1.18, 0.28 + confidence * 0.25, -1.28, 0.12);
      const thumbRest = this.rest[`${side}Thumb`]?.rotation.z ?? 0;
      const direction = side === "Left" ? 1 : -1;
      this.setBoneAngle(
        `${side}Thumb`,
        thumbRest - direction * pinch * 0.58,
        0.28 + confidence * 0.25,
        direction > 0 ? -0.15 : -1.3,
        direction > 0 ? 1.3 : 0.15,
      );

      const handDepth = clamp(-((hand.landmarks[0].z ?? 0) * 2.8), -0.55, 0.72);
      this.setBoneDepth(`${side}Hand`, handDepth, 0.42);
    }
  }

  updateRig(body, face, now) {
    const points = body.points;
    if (!points?.length) return;
    const torsoDepth = averageDepth(points, [11, 12, 23, 24]);

    this.driveChain(points, ["LeftUpperArm", "LeftLowerArm", "LeftHand"], [11, 13, 15], torsoDepth, "arm");
    this.driveChain(points, ["RightUpperArm", "RightLowerArm", "RightHand"], [12, 14, 16], torsoDepth, "arm");
    this.driveChain(points, ["LeftUpperLeg", "LeftLowerLeg", "LeftFoot"], [23, 25, 27], torsoDepth, "leg");
    this.driveChain(points, ["RightUpperLeg", "RightLowerLeg", "RightFoot"], [24, 26, 28], torsoDepth, "leg");
    this.driveHands(body.hands, points);

    this.setBoneAngle("Spine", -body.angle * 0.16, 0.28);
    this.setBoneAngle("Chest", -body.angle * 0.12, 0.28);

    const leftEar = points[7];
    const rightEar = points[8];
    if (leftEar && rightEar) {
      const headRoll = normalizeHalfTurn(Math.atan2(rightEar.y - leftEar.y, rightEar.x - leftEar.x));
      this.setBoneAngle("Head", -headRoll * 0.72, 0.34);
    }

    const shapes = face?.blendShapes ?? {};
    const blinkClock = (now % 4200) / 4200;
    const autoBlink = face ? 0 : (blinkClock > 0.965 ? Math.sin(((blinkClock - 0.965) / 0.035) * Math.PI) : 0);
    this.setMorph("eyeBlinkLeft", shapes.eyeBlinkLeft ?? autoBlink, 0.55);
    this.setMorph("eyeBlinkRight", shapes.eyeBlinkRight ?? autoBlink, 0.55);
    this.setMorph("jawOpen", shapes.jawOpen ?? 0.025, 0.48);
    this.setMorph("mouthSmileLeft", shapes.mouthSmileLeft ?? 0.08, 0.38);
    this.setMorph("mouthSmileRight", shapes.mouthSmileRight ?? 0.08, 0.38);
    this.setMorph("bellyPuff", 0.3 + Math.sin(now * 0.0042) * 0.12 + body.motion * 1.8, 0.28);

    if (face?.landmarks?.length) {
      const leftCheek = face.landmarks[234];
      const rightCheek = face.landmarks[454];
      const nose = face.landmarks[1];
      const head = this.bones.Head;
      if (leftCheek && rightCheek && nose && head) {
        const centerX = (leftCheek.x + rightCheek.x) / 2;
        const span = Math.max(Math.abs(rightCheek.x - leftCheek.x), 0.001);
        const yaw = clamp((nose.x - centerX) / span, -0.5, 0.5);
        head.rotation.y = THREE.MathUtils.lerp(head.rotation.y, -yaw * 0.9, 0.3);
      }
    }
  }

  render(body, face, now, width, height) {
    if (!this.ready || !this.avatar) return false;
    this.resize(width, height);
    this.avatar.visible = true;

    const targetHeight = (body.height / height) * FRAME_HEIGHT * 1.04;
    const scale = targetHeight / this.modelHeight;
    const targetX = (body.x / width - 0.5) * this.frameWidth;
    const targetY = (0.5 - body.y / height) * FRAME_HEIGHT;
    this.avatar.scale.setScalar(scale);
    this.avatar.position.set(
      targetX - this.modelCenter.x * scale,
      targetY - this.modelCenter.y * scale,
      0,
    );

    this.updateRig(body, face, now);
    this.avatar.updateMatrixWorld(true);
    this.renderer.render(this.scene, this.camera);
    return true;
  }

  clear() {
    if (this.avatar) this.avatar.visible = false;
    this.renderer.clear();
  }

  compositeInto(context, width, height) {
    if (!this.ready || !this.avatar?.visible) return;
    context.drawImage(this.canvas, 0, 0, width, height);
  }

  dispose() {
    this.avatar?.traverse((object) => {
      if (!object.isMesh) return;
      object.geometry?.dispose();
      if (Array.isArray(object.material)) object.material.forEach((material) => material.dispose());
      else object.material?.dispose();
    });
    this.renderer.dispose();
  }
}
