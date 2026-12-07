import { test } from "node:test";
import assert from "node:assert/strict";
import {
  WAN3_REFERENCE_LIMITS,
  WAN3_SCENE_MODEL,
  WAN3_SPARK_PER_SECOND,
  wan3DurationValid,
  wan3PremiumSparkMessage,
  wan3Ratio,
  wan3Resolution,
  wan3SceneWorkflowBody,
  wan3SparkCost,
} from "../../../supabase/functions/_shared/wan3-scene-rules.ts";

const base = {
  prompt: "A woman in a red coat turns toward the camera.",
  startImageUrl: "https://cdn.example/first.png",
  imageUrls: ["https://cdn.example/second.png"],
  aspectRatio: "9:16",
  duration: 15,
};

test("WAN 3 clips must be whole seconds between 2 and 30", () => {
  assert.equal(wan3DurationValid(2), true);
  assert.equal(wan3DurationValid(15), true);
  assert.equal(wan3DurationValid(30), true);
  assert.equal(wan3DurationValid(1), false);
  assert.equal(wan3DurationValid(31), false);
  assert.equal(wan3DurationValid(15.5), false);
});

test("WAN 3 uses its own model selector, ratio and resolution defaults", () => {
  assert.equal(WAN3_SCENE_MODEL, "wan3.0-spicy-video");
  assert.equal(wan3Ratio("9:16"), "9:16");
  assert.equal(wan3Ratio("4:5"), "adaptive");
  assert.equal(wan3Resolution(undefined), 720);
  assert.equal(wan3Resolution(1080), 1080);
  assert.equal(wan3Resolution(500), 720);
});

test("WAN 3 bills Premium Spark per second, reference seconds included", () => {
  assert.deepEqual(WAN3_SPARK_PER_SECOND, { 480: 16, 720: 32, 1080: 64 });
  assert.equal(wan3SparkCost(720, 15), 480);
  assert.equal(wan3SparkCost(720, 15, 5), 640);
  assert.match(wan3PremiumSparkMessage(0), /Premium Spark/);
});

test("First-frame scenes send only the opening frame as a frame anchor", () => {
  const body = wan3SceneWorkflowBody({ ...base, videoMode: "first-frame" });
  const step = body.input.steps[0];
  assert.equal(step.toolName, "animate_photo");
  assert.equal(step.arguments.videoModel, WAN3_SCENE_MODEL);
  assert.equal(step.arguments.sourceImageIndex, -1);
  assert.equal(step.arguments.frameRole, "start");
  assert.equal(step.arguments.referenceImageIndices, undefined);
  assert.equal(step.arguments.duration, 15);
  assert.equal(step.arguments.ratio, "9:16");
  assert.equal(step.arguments.targetResolution, 720);
  assert.equal(step.arguments.generateAudio, true);
  assert.equal(step.arguments.expandPrompt, false);
  assert.equal(body.media_references.length, 1);
  assert.equal(body.safe_content_filter, false);
  assert.equal(body.billing_mode, "tokens");
  assert.equal(body.token_type, "spark");
  assert.equal(body.confirm_cost, true);
});

test("Reference scenes use loose image and video indices without a frame anchor", () => {
  const body = wan3SceneWorkflowBody({ ...base, videoMode: "references", referenceVideoUrl: "https://cdn.example/motion.mp4" });
  const step = body.input.steps[0];
  assert.equal(step.toolName, "generate_video");
  assert.equal(step.arguments.sourceImageIndex, undefined);
  assert.deepEqual(step.arguments.referenceImageIndices, [-1, -2]);
  assert.deepEqual(step.arguments.referenceVideoIndices, [-1]);
  assert.deepEqual(body.media_references.map(r => r.kind), ["image", "image", "video"]);
  assert.equal(body.media_references.length, WAN3_REFERENCE_LIMITS.images > 2 ? 3 : body.media_references.length);
});

test("Reference scenes drop the video when none was uploaded", () => {
  const body = wan3SceneWorkflowBody({ ...base, videoMode: "references" });
  assert.equal(body.input.steps[0].arguments.referenceVideoIndices, undefined);
  assert.deepEqual(body.media_references.map(r => r.kind), ["image", "image"]);
});

test("Out-of-range WAN 3 durations are rejected before submission", () => {
  assert.throws(() => wan3SceneWorkflowBody({ ...base, duration: 45 }), /2 and 30/);
});
