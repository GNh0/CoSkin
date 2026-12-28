// Run with Node 22+ on the downloaded ZIP and its .sig companion.
import { readFileSync } from "node:fs";
import { createPublicKey, verify } from "node:crypto";
import { strict as assert } from "node:assert";
const path = process.argv[2];
const key = createPublicKey({
  key: readFileSync(
    new URL("../../assets/update-publisher.spki", import.meta.url),
  ),
  format: "der",
  type: "spki",
});
assert(
  verify(
    "sha256",
    readFileSync(path),
    { key, dsaEncoding: "ieee-p1363" },
    readFileSync(path + ".sig"),
  ),
);
console.log("CoSkin preview signature OK");
