import { readFile } from "node:fs/promises";

const GLB_PATH = new URL("../public/assets/naiwa-rig.glb", import.meta.url);
const bytes = await readFile(GLB_PATH);

if (bytes.toString("utf8", 0, 4) !== "glTF") {
  throw new Error("Avatar is not a binary glTF file");
}

const version = bytes.readUInt32LE(4);
const declaredLength = bytes.readUInt32LE(8);
if (version !== 2 || declaredLength !== bytes.length) {
  throw new Error(`Invalid GLB header: version=${version}, length=${declaredLength}/${bytes.length}`);
}

let offset = 12;
let document = null;
while (offset < bytes.length) {
  const chunkLength = bytes.readUInt32LE(offset);
  const chunkType = bytes.readUInt32LE(offset + 4);
  const chunk = bytes.subarray(offset + 8, offset + 8 + chunkLength);
  if (chunkType === 0x4e4f534a) {
    document = JSON.parse(chunk.toString("utf8").replace(/\0+$/g, "").trim());
    break;
  }
  offset += 8 + chunkLength;
}

if (!document) throw new Error("GLB is missing its JSON chunk");

const nodeNames = new Set((document.nodes ?? []).map((node) => node.name).filter(Boolean));
const requiredBones = [
  "Hips", "Spine", "Chest", "Neck", "Head",
  "LeftUpperArm", "LeftLowerArm", "LeftHand", "LeftThumb", "LeftFingers",
  "RightUpperArm", "RightLowerArm", "RightHand", "RightThumb", "RightFingers",
  "LeftUpperLeg", "LeftLowerLeg", "LeftFoot",
  "RightUpperLeg", "RightLowerLeg", "RightFoot",
];
const missingBones = requiredBones.filter((name) => !nodeNames.has(name));
if (missingBones.length) throw new Error(`Missing rig bones: ${missingBones.join(", ")}`);

if (!(document.skins?.length > 0)) throw new Error("GLB contains no skin/skeleton");
const targetNames = new Set();
let morphPrimitiveCount = 0;
for (const mesh of document.meshes ?? []) {
  for (const name of mesh.extras?.targetNames ?? []) targetNames.add(name);
  for (const primitive of mesh.primitives ?? []) {
    if (primitive.targets?.length) morphPrimitiveCount += 1;
  }
}

const requiredTargets = [
  "eyeBlinkLeft",
  "eyeBlinkRight",
  "jawOpen",
  "mouthSmileLeft",
  "mouthSmileRight",
  "bellyPuff",
];
const missingTargets = requiredTargets.filter((name) => !targetNames.has(name));
if (missingTargets.length) throw new Error(`Missing blendshapes: ${missingTargets.join(", ")}`);
if (!morphPrimitiveCount) throw new Error("GLB contains no morph target primitives");

if (!nodeNames.has("BodyOccluderProxy")) throw new Error("GLB is missing BodyOccluderProxy");

console.log(JSON.stringify({
  fileBytes: bytes.length,
  nodes: document.nodes?.length ?? 0,
  meshes: document.meshes?.length ?? 0,
  skins: document.skins.length,
  joints: document.skins[0].joints.length,
  morphPrimitives: morphPrimitiveCount,
  blendShapes: [...targetNames].sort(),
  occluder: "BodyOccluderProxy",
}, null, 2));
