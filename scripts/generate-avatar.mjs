import { mkdir, writeFile } from "node:fs/promises";
import * as THREE from "three";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";

// GLTFExporter uses the browser FileReader API even when no textures are present.
// This small standards-compatible bridge keeps the asset generator deterministic
// under Node without introducing a headless browser dependency.
globalThis.FileReader ??= class FileReader {
  result = null;
  onloadend = null;
  onerror = null;

  readAsArrayBuffer(blob) {
    blob.arrayBuffer()
      .then((value) => {
        this.result = value;
        this.onloadend?.({ target: this });
      })
      .catch((error) => this.onerror?.(error));
  }

  readAsDataURL(blob) {
    blob.arrayBuffer()
      .then((value) => {
        const base64 = Buffer.from(value).toString("base64");
        this.result = `data:${blob.type};base64,${base64}`;
        this.onloadend?.({ target: this });
      })
      .catch((error) => this.onerror?.(error));
  }
};

const OUTPUT_PATH = new URL("../public/assets/naiwa-rig.glb", import.meta.url);
const yellow = new THREE.MeshPhysicalMaterial({
  name: "NaiwaYellow",
  color: 0xffc62f,
  roughness: 0.72,
  metalness: 0,
  clearcoat: 0.12,
  clearcoatRoughness: 0.8,
});
const bellyMaterial = new THREE.MeshPhysicalMaterial({
  name: "CreamBelly",
  color: 0xffe7ad,
  roughness: 0.88,
  metalness: 0,
  clearcoat: 0.06,
});
const green = new THREE.MeshStandardMaterial({
  name: "EyeRingGreen",
  color: 0x83bd62,
  roughness: 0.68,
  metalness: 0,
});
const charcoal = new THREE.MeshStandardMaterial({
  name: "CharcoalHandsFeet",
  color: 0x332d24,
  roughness: 0.88,
  metalness: 0,
});
const black = new THREE.MeshStandardMaterial({
  name: "FaceBlack",
  color: 0x17140f,
  roughness: 0.7,
  metalness: 0,
});

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function makeBone(name, position) {
  const bone = new THREE.Bone();
  bone.name = name;
  bone.position.copy(position);
  return bone;
}

function createRig() {
  const hips = makeBone("Hips", new THREE.Vector3(0, -0.15, 0));
  const spine = makeBone("Spine", new THREE.Vector3(0, 0.55, 0));
  const chest = makeBone("Chest", new THREE.Vector3(0, 0.65, 0));
  const neck = makeBone("Neck", new THREE.Vector3(0, 0.52, 0));
  const head = makeBone("Head", new THREE.Vector3(0, 0.28, 0));

  const leftUpperArm = makeBone("LeftUpperArm", new THREE.Vector3(0.86, 0.22, 0));
  const leftLowerArm = makeBone("LeftLowerArm", new THREE.Vector3(0, -0.82, 0));
  const leftHand = makeBone("LeftHand", new THREE.Vector3(0, -0.68, 0));
  const rightUpperArm = makeBone("RightUpperArm", new THREE.Vector3(-0.86, 0.22, 0));
  const rightLowerArm = makeBone("RightLowerArm", new THREE.Vector3(0, -0.82, 0));
  const rightHand = makeBone("RightHand", new THREE.Vector3(0, -0.68, 0));
  const leftThumb = makeBone("LeftThumb", new THREE.Vector3(0.12, -0.08, 0.02));
  const leftFingers = makeBone("LeftFingers", new THREE.Vector3(0, -0.16, 0));
  const rightThumb = makeBone("RightThumb", new THREE.Vector3(-0.12, -0.08, 0.02));
  const rightFingers = makeBone("RightFingers", new THREE.Vector3(0, -0.16, 0));

  const leftUpperLeg = makeBone("LeftUpperLeg", new THREE.Vector3(0.34, -0.43, 0));
  const leftLowerLeg = makeBone("LeftLowerLeg", new THREE.Vector3(0, -0.92, 0));
  const leftFoot = makeBone("LeftFoot", new THREE.Vector3(0, -0.82, 0.08));
  const rightUpperLeg = makeBone("RightUpperLeg", new THREE.Vector3(-0.34, -0.43, 0));
  const rightLowerLeg = makeBone("RightLowerLeg", new THREE.Vector3(0, -0.92, 0));
  const rightFoot = makeBone("RightFoot", new THREE.Vector3(0, -0.82, 0.08));

  hips.add(spine, leftUpperLeg, rightUpperLeg);
  spine.add(chest);
  chest.add(neck, leftUpperArm, rightUpperArm);
  neck.add(head);
  leftUpperArm.add(leftLowerArm);
  leftLowerArm.add(leftHand);
  leftHand.add(leftThumb, leftFingers);
  rightUpperArm.add(rightLowerArm);
  rightLowerArm.add(rightHand);
  rightHand.add(rightThumb, rightFingers);
  leftUpperLeg.add(leftLowerLeg);
  leftLowerLeg.add(leftFoot);
  rightUpperLeg.add(rightLowerLeg);
  rightLowerLeg.add(rightFoot);

  const bones = [
    hips,
    spine,
    chest,
    neck,
    head,
    leftUpperArm,
    leftLowerArm,
    leftHand,
    leftThumb,
    leftFingers,
    rightUpperArm,
    rightLowerArm,
    rightHand,
    rightThumb,
    rightFingers,
    leftUpperLeg,
    leftLowerLeg,
    leftFoot,
    rightUpperLeg,
    rightLowerLeg,
    rightFoot,
  ];

  return {
    root: hips,
    bones,
    index: Object.fromEntries(bones.map((bone, index) => [bone.name, index])),
    named: Object.fromEntries(bones.map((bone) => [bone.name, bone])),
  };
}

function setSkinPair(indices, weights, vertex, first, second, mix) {
  const offset = vertex * 4;
  indices[offset] = first;
  indices[offset + 1] = second;
  weights[offset] = 1 - mix;
  weights[offset + 1] = mix;
}

function createBodyGeometry(rig) {
  const geometry = new THREE.SphereGeometry(1, 48, 32);
  const position = geometry.getAttribute("position");
  const skinIndices = new Uint16Array(position.count * 4);
  const skinWeights = new Float32Array(position.count * 4);

  for (let i = 0; i < position.count; i += 1) {
    const originalX = position.getX(i);
    const originalY = position.getY(i);
    const originalZ = position.getZ(i);
    const vertical = (originalY + 1) / 2;
    const bellyBulge = Math.sin(Math.PI * clamp(vertical * 0.92, 0, 1));
    const shoulderTaper = THREE.MathUtils.lerp(1.16, 0.76, clamp((originalY + 0.1) / 1.1, 0, 1));
    const lowerPear = THREE.MathUtils.lerp(1.08, 0.88, clamp((-originalY - 0.48) / 0.52, 0, 1));
    const profile = (0.84 + bellyBulge * 0.22) * shoulderTaper * lowerPear;
    const x = originalX * 1.12 * profile;
    const y = originalY * 1.38 + 0.36;
    const z = originalZ * 0.78 * (0.9 + bellyBulge * 0.15);
    position.setXYZ(i, x, y, z);

    if (y < 0.05) {
      setSkinPair(skinIndices, skinWeights, i, rig.index.Hips, rig.index.Spine, THREE.MathUtils.clamp((y + 0.85) / 0.9, 0, 1));
    } else if (y < 0.95) {
      setSkinPair(skinIndices, skinWeights, i, rig.index.Spine, rig.index.Chest, THREE.MathUtils.clamp((y - 0.05) / 0.9, 0, 1));
    } else {
      setSkinPair(skinIndices, skinWeights, i, rig.index.Chest, rig.index.Neck, THREE.MathUtils.clamp((y - 0.95) / 0.75, 0, 1));
    }
  }

  geometry.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(skinIndices, 4));
  geometry.setAttribute("skinWeight", new THREE.Float32BufferAttribute(skinWeights, 4));
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.name = "NaiwaBodyGeometry";
  return geometry;
}

function addRelativeMorphTargets(mesh, targets) {
  const geometry = mesh.geometry;
  const position = geometry.getAttribute("position");
  geometry.morphTargetsRelative = true;
  geometry.morphAttributes.position = targets.map(({ offset }) => {
    const array = new Float32Array(position.count * 3);
    for (let i = 0; i < position.count; i += 1) {
      const delta = offset(
        position.getX(i),
        position.getY(i),
        position.getZ(i),
        i,
      );
      array[i * 3] = delta.x;
      array[i * 3 + 1] = delta.y;
      array[i * 3 + 2] = delta.z;
    }
    return new THREE.Float32BufferAttribute(array, 3);
  });
  mesh.morphTargetDictionary = Object.fromEntries(targets.map((target, index) => [target.name, index]));
  mesh.morphTargetInfluences = targets.map(() => 0);
  mesh.userData.blendShapes = targets.map((target) => target.name);
}

function makeLimb(bone, name, length, radiusTop, radiusBottom, material) {
  const geometry = new THREE.CylinderGeometry(radiusBottom, radiusTop, length, 18, 4, false);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name;
  mesh.position.y = -length / 2;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  bone.add(mesh);
  return mesh;
}

function makeEndMesh(bone, name, scale, material, position = new THREE.Vector3()) {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 22, 14), material);
  mesh.name = name;
  mesh.position.copy(position);
  mesh.scale.copy(scale);
  mesh.castShadow = true;
  bone.add(mesh);
  return mesh;
}

function createEye(headBone, side) {
  const sign = side === "Left" ? 1 : -1;
  const eyeRoot = new THREE.Group();
  eyeRoot.name = `${side}EyeRoot`;
  eyeRoot.position.set(sign * 0.25, 0.49, 0.43);
  headBone.add(eyeRoot);

  const ring = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), green);
  ring.name = `${side}EyeRing`;
  ring.scale.set(0.18, 0.18, 0.105);
  eyeRoot.add(ring);

  const pupil = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), black);
  pupil.name = `${side}Eye`;
  pupil.position.z = 0.096;
  pupil.scale.set(0.095, 0.105, 0.045);
  eyeRoot.add(pupil);
  addRelativeMorphTargets(pupil, [{
    name: side === "Left" ? "eyeBlinkLeft" : "eyeBlinkRight",
    offset: (x, y) => new THREE.Vector3(0, -y * 0.86, -Math.abs(y) * 0.035),
  }]);
}

function createFace(headBone) {
  createEye(headBone, "Left");
  createEye(headBone, "Right");

  const mouthGeometry = new THREE.SphereGeometry(1, 28, 16);
  const mouth = new THREE.Mesh(mouthGeometry, black);
  mouth.name = "Mouth";
  mouth.position.set(0, 0.12, 0.525);
  mouth.scale.set(0.19, 0.042, 0.035);
  headBone.add(mouth);
  addRelativeMorphTargets(mouth, [
    {
      name: "jawOpen",
      offset: (x, y) => new THREE.Vector3(0, Math.sign(y || 1) * 0.72, Math.abs(y) * 0.06),
    },
    {
      name: "mouthSmileLeft",
      offset: (x) => new THREE.Vector3(0, x > 0 ? Math.abs(x) * 0.36 : 0, 0),
    },
    {
      name: "mouthSmileRight",
      offset: (x) => new THREE.Vector3(0, x < 0 ? Math.abs(x) * 0.36 : 0, 0),
    },
  ]);
}

function createBelly(spineBone) {
  const geometry = new THREE.SphereGeometry(1, 36, 24);
  const belly = new THREE.Mesh(geometry, bellyMaterial);
  belly.name = "BellyPatch";
  belly.position.set(0, -0.02, 0.735);
  belly.scale.set(0.86, 1.0, 0.065);
  belly.castShadow = false;
  spineBone.add(belly);
  addRelativeMorphTargets(belly, [{
    name: "bellyPuff",
    offset: (x, y, z) => new THREE.Vector3(x * 0.09, y * 0.07, Math.max(z, 0) * 0.24),
  }]);
  return belly;
}

function createMitten(handBone, side) {
  const sign = side === "Left" ? 1 : -1;
  makeEndMesh(
    handBone,
    `${side}PalmMesh`,
    new THREE.Vector3(0.17, 0.2, 0.145),
    charcoal,
    new THREE.Vector3(0, -0.1, 0),
  );
  const fingers = handBone.getObjectByName(`${side}Fingers`);
  const thumb = handBone.getObjectByName(`${side}Thumb`);
  makeLimb(fingers, `${side}FingersMesh`, 0.18, 0.1, 0.075, charcoal);
  const thumbMesh = makeLimb(thumb, `${side}ThumbMesh`, 0.15, 0.075, 0.055, charcoal);
  thumb.rotation.z = sign * 0.62;
  thumbMesh.position.y = -0.075;
}

function buildAvatar() {
  const scene = new THREE.Scene();
  scene.name = "NaiwaAvatarScene";
  scene.userData = {
    asset: "NaiwaCameraRig",
    version: 2,
    coordinateSystem: "Y_UP_Z_FORWARD",
    occlusion: "BodyOccluderProxy plus pose-driven limb depth",
  };

  const avatar = new THREE.Group();
  avatar.name = "NaiwaAvatar";
  scene.add(avatar);

  const rig = createRig();
  const bodyGeometry = createBodyGeometry(rig);
  const body = new THREE.SkinnedMesh(bodyGeometry, yellow);
  body.name = "BodyMesh";
  body.castShadow = true;
  body.receiveShadow = true;
  body.frustumCulled = false;
  body.userData = { role: "visibleDepthSurface" };
  body.add(rig.root);
  avatar.add(body);
  body.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(rig.bones);
  body.bind(skeleton);

  const occluderMaterial = new THREE.MeshBasicMaterial({ color: 0x000000 });
  occluderMaterial.name = "OccluderDepthOnly";
  const occluder = new THREE.Mesh(bodyGeometry.clone(), occluderMaterial);
  occluder.name = "BodyOccluderProxy";
  occluder.scale.set(0.92, 0.94, 0.9);
  occluder.visible = false;
  occluder.userData = { role: "depthOnlyOccluder", enableAtRuntime: true };
  avatar.add(occluder);

  const headGeometry = new THREE.SphereGeometry(1, 48, 32);
  const headPosition = headGeometry.getAttribute("position");
  for (let index = 0; index < headPosition.count; index += 1) {
    const x = headPosition.getX(index);
    const y = headPosition.getY(index);
    const z = headPosition.getZ(index);
    const pear = THREE.MathUtils.lerp(1.05, 0.82, clamp((y + 1) / 2, 0, 1));
    const muzzle = Math.max(0, 1 - Math.abs(y + 0.08) * 1.8) * Math.max(z, 0) * 0.08;
    headPosition.setXYZ(index, x * pear, y, z + muzzle);
  }
  headGeometry.computeVertexNormals();
  const headMesh = new THREE.Mesh(headGeometry, yellow);
  headMesh.name = "HeadMesh";
  headMesh.position.set(0, 0.35, 0);
  headMesh.scale.set(0.58, 0.76, 0.55);
  headMesh.castShadow = true;
  rig.named.Head.add(headMesh);

  createFace(rig.named.Head);
  createBelly(rig.named.Spine);

  makeLimb(rig.named.LeftUpperArm, "LeftUpperArmMesh", 0.82, 0.17, 0.135, yellow);
  makeLimb(rig.named.LeftLowerArm, "LeftLowerArmMesh", 0.68, 0.135, 0.105, yellow);
  makeLimb(rig.named.RightUpperArm, "RightUpperArmMesh", 0.82, 0.17, 0.135, yellow);
  makeLimb(rig.named.RightLowerArm, "RightLowerArmMesh", 0.68, 0.135, 0.105, yellow);
  createMitten(rig.named.LeftHand, "Left");
  createMitten(rig.named.RightHand, "Right");

  makeLimb(rig.named.LeftUpperLeg, "LeftUpperLegMesh", 0.92, 0.19, 0.13, yellow);
  makeLimb(rig.named.LeftLowerLeg, "LeftLowerLegMesh", 0.82, 0.13, 0.075, yellow);
  makeLimb(rig.named.RightUpperLeg, "RightUpperLegMesh", 0.92, 0.19, 0.13, yellow);
  makeLimb(rig.named.RightLowerLeg, "RightLowerLegMesh", 0.82, 0.13, 0.075, yellow);
  makeEndMesh(rig.named.LeftFoot, "LeftFootMesh", new THREE.Vector3(0.15, 0.095, 0.27), charcoal, new THREE.Vector3(0, -0.1, 0.17));
  makeEndMesh(rig.named.RightFoot, "RightFootMesh", new THREE.Vector3(0.15, 0.095, 0.27), charcoal, new THREE.Vector3(0, -0.1, 0.17));

  avatar.traverse((object) => {
    if (object.isMesh) {
      object.castShadow = true;
      object.receiveShadow = true;
    }
  });

  return scene;
}

const scene = buildAvatar();
const exporter = new GLTFExporter();
const glb = await exporter.parseAsync(scene, {
  binary: true,
  trs: true,
  onlyVisible: false,
});

await mkdir(new URL("../public/assets/", import.meta.url), { recursive: true });
await writeFile(OUTPUT_PATH, Buffer.from(glb));
console.log(`Wrote ${OUTPUT_PATH.pathname} (${glb.byteLength} bytes)`);
