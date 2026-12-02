import { expect, it } from "@rstest/core";
import { playbackSpeeds } from "../src/components/viewer/playback-speed";

it("offers the supported trajectory playback rates in increasing order", () => {
  expect(playbackSpeeds).toEqual([0.125, 0.25, 0.5, 1, 2, 4, 8]);
});
