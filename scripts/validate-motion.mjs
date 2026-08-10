import { solveTwoBoneIK } from "../src/avatar3d.js";
import { LandmarkStabilizer, measureHandGesture } from "../src/tracking.js";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const stabilizer = new LandmarkStabilizer({ minCutoff: 1, beta: 0.045 });
const raw = [];
const filtered = [];
for (let frame = 0; frame < 120; frame += 1) {
  const jitter = Math.sin(frame * 2.31) * 0.018 + Math.cos(frame * 0.77) * 0.008;
  raw.push(0.5 + jitter);
  filtered.push(stabilizer.filter([
    { x: 0.5 + jitter, y: 0.5, z: 0, visibility: 0.9 },
  ], frame * (1000 / 60))[0].x);
}

const rms = (values) => Math.sqrt(values.reduce((sum, value) => sum + (value - 0.5) ** 2, 0) / values.length);
const rawRms = rms(raw.slice(20));
const filteredRms = rms(filtered.slice(20));
assert(filteredRms < rawRms * 0.58, `Filter did not reduce jitter enough: ${filteredRms}/${rawRms}`);

let response = filtered.at(-1);
for (let frame = 120; frame < 132; frame += 1) {
  response = stabilizer.filter([
    { x: 0.8, y: 0.5, z: 0, visibility: 0.95 },
  ], frame * (1000 / 60))[0].x;
}
assert(response > 0.68, `Filter response is too sluggish: ${response}`);

const ik = solveTwoBoneIK(
  { x: 0, y: 0 },
  { x: 0, y: 1 },
  { x: 1, y: 1 },
  { upper: 1, lower: 1 },
  2.68,
);
assert(Math.abs(ik.root) < 0.001, `IK root angle is wrong: ${ik.root}`);
assert(Math.abs(ik.child - Math.PI / 2) < 0.001, `IK elbow angle is wrong: ${ik.child}`);

function makeHand(tips) {
  const hand = Array.from({ length: 21 }, () => ({ x: 0, y: -0.6, z: 0 }));
  hand[0] = { x: 0, y: 0, z: 0 };
  hand[5] = { x: -0.5, y: -0.8, z: 0 };
  hand[9] = { x: 0, y: -1, z: 0 };
  hand[17] = { x: 0.5, y: -0.8, z: 0 };
  [4, 8, 12, 16, 20].forEach((index, tipIndex) => {
    hand[index] = { ...tips[tipIndex], z: 0 };
  });
  return hand;
}

const openHand = makeHand([
  { x: -1, y: -1.2 },
  { x: -0.6, y: -2 },
  { x: 0, y: -2.2 },
  { x: 0.55, y: -2 },
  { x: 1, y: -1.7 },
]);
const fistHand = makeHand([
  { x: -0.2, y: -0.65 },
  { x: -0.15, y: -0.72 },
  { x: 0, y: -0.75 },
  { x: 0.15, y: -0.7 },
  { x: 0.22, y: -0.63 },
]);
const pinchHand = openHand.map((point) => ({ ...point }));
pinchHand[4] = { ...pinchHand[8] };
const openGesture = measureHandGesture(openHand);
const fistGesture = measureHandGesture(fistHand);
const pinchGesture = measureHandGesture(pinchHand);
assert(openGesture.openness > 0.65, `Open hand not recognized: ${openGesture.openness}`);
assert(fistGesture.curl > 0.82, `Fist not recognized: ${fistGesture.curl}`);
assert(pinchGesture.pinch > 0.95, `Pinch not recognized: ${pinchGesture.pinch}`);

console.log(JSON.stringify({
  jitter: { rawRms, filteredRms, reduction: 1 - filteredRms / rawRms },
  responseAfter200ms: response,
  ik: { root: ik.root, child: ik.child },
  gestures: { openGesture, fistGesture, pinchGesture },
}, null, 2));
