// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { configureMcpToolPolicies, toolAccess } from "../files/openclaw-seed/extensions/automation-context.ts";

const chart = fileURLToPath(new URL("..", import.meta.url));
const tools = ["list_failed_jobs", "search_runs", "get_verdict", "analyze_job", "get_analysis"];
const enabled = [
  "--set", "modules.attribution.enabled=true",
  "--set-string", "externalMcpServers.attribution.url=https://attribution.example.test/mcp",
  "--set", "externalMcpServers.attribution.secretHeaders.Authorization.name=attribution-credentials",
  "--set", "externalMcpServers.attribution.secretHeaders.Authorization.key=token",
  "--set-string", "externalMcpServers.attribution.secretHeaders.Authorization.prefix=Bearer ",
  "--set", "externalMcpServers.attribution.toolPolicy.defaultAccess=edit",
  "--set-json", `externalMcpServers.attribution.toolPolicy.viewTools=${JSON.stringify(tools)}`,
];

function render(...args) {
  return execFileSync("helm", ["template", "mosaic", chart, "--namespace", "mosaic-test", ...args], {
    encoding: "utf8",
  });
}

function rejected(...args) {
  const result = spawnSync("helm", ["template", "mosaic", chart, "--namespace", "mosaic-test", ...args], {
    encoding: "utf8",
  });
  assert.notEqual(result.status, 0, result.stderr);
  return result.stderr;
}

test("does not advertise Attribution when disabled; stale plugin is removed at startup", () => {
  const seed = render("--show-only", "templates/openclaw-seed-configmap.yaml");
  const runtime = render("--show-only", "templates/openclaw.yaml");
  assert.doesNotMatch(seed, /attribution\.SKILL\.md|Attribution Job RCA|attribution__list_failed_jobs/);
  assert.doesNotMatch(runtime, /cp \/seed\/attribution\.SKILL\.md/);
  assert.match(runtime, /rm -rf \/home\/node\/\.openclaw\/extensions\/automation-guard \\\n\s+\/home\/node\/\.openclaw\/extensions\/attribution/);
  assert.match(runtime, /\/home\/node\/\.openclaw\/workspace\/skills\/attribution/);
});

test("registers an external MCP server and seeds only the skill, not a second plugin", () => {
  const seed = render(...enabled, "--show-only", "templates/openclaw-seed-configmap.yaml");
  const runtime = render(...enabled, "--show-only", "templates/openclaw.yaml");
  const ui = render(...enabled, "--show-only", "templates/mosaic-ui.yaml");
  assert.match(seed, /attribution\.SKILL\.md: \|-/);
  assert.match(seed, /"attribution":\{"headers":\{"Authorization":"Bearer \$\{MOSAIC_MCP_[A-F0-9]{16}\}"\},"transport":"streamable-http","url":"https:\/\/attribution\.example\.test\/mcp"\}/);
  assert.match(seed, /"attribution": \{"defaultAccess":"edit","viewTools":\["list_failed_jobs","search_runs","get_verdict","analyze_job","get_analysis"\]\}/);
  assert.match(seed, /For failed Kubernetes training or inference Jobs/);
  assert.match(seed, /attribution__list_failed_jobs/);
  assert.doesNotMatch(seed, /attribution\.index\.ts|attribution\.openclaw\.plugin\.json|attribution-credentials/);
  assert.match(runtime, /cp \/seed\/attribution\.SKILL\.md \/home\/node\/\.openclaw\/workspace\/skills\/attribution\/SKILL\.md/);
  assert.match(runtime, /name: MOSAIC_MCP_[A-F0-9]{16}[\s\S]*?name: "attribution-credentials"[\s\S]*?key: "token"/);
  assert.doesNotMatch(ui, /attribution\.example\.test|attribution-credentials|MOSAIC_MCP_/);
});

test("rejects unconfigured, unsafe, or incomplete Attribution MCP settings", () => {
  assert.match(rejected("--set", "modules.attribution.enabled=true"), /requires externalMcpServers\.attribution/);
  assert.match(rejected(
    "--set-string", "externalMcpServers.attribution.url=https://attribution.example.test/mcp",
  ), /requires modules.attribution.enabled=true/);
  assert.match(rejected(
    "--set", "openclaw.bootstrapSkills[0]=attribution",
  ), /cannot preload attribution/);
  for (const [extra, expected] of [
    [["--set", "externalMcpServers.attribution.transport=sse"], /transport must be streamable-http/],
    [["--set", "externalMcpServers.attribution.toolPolicy.defaultAccess=view"], /defaultAccess must be edit/],
    [["--set-json", "externalMcpServers.attribution.toolPolicy.viewTools=[\"search_runs\"]"], /must contain exactly the five/],
    [["--set-string", "externalMcpServers.attribution.secretHeaders.Authorization.prefix=Token "], /Bearer prefix/],
    [["--set-string", "externalMcpServers.attribution.url=http://10.6.131.35:31818/mcp"], /URL must use HTTPS|url must use HTTPS/],
  ]) {
    assert.match(rejected(...enabled, ...extra), expected);
  }
});

test("permits only the agreed MCP tools in View, without granting future tools access", () => {
  configureMcpToolPolicies({
    attribution: { defaultAccess: "edit", viewTools: tools },
  });
  try {
    for (const name of tools) assert.equal(toolAccess(`attribution__${name}`), "read", name);
    assert.equal(toolAccess("attribution__delete_run"), "edit");
    assert.equal(toolAccess("attribution_analyze_job"), "unknown");
    assert.equal(toolAccess("unconfigured__analyze_job"), "unknown");
  } finally {
    configureMcpToolPolicies(undefined);
  }
  const skill = readFileSync(new URL("../files/openclaw-seed/skills/attribution/SKILL.md", import.meta.url), "utf8");
  for (const name of tools) assert.ok(skill.includes(`attribution__${name}`), name);
});
