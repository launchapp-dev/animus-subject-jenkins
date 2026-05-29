import { describe, expect, it } from "vitest";
import { assigneeFromBuild, buildId, createParameters, jobPathToUrlPath, labelsFromBuild, listParams, matchesFilters, parseBuildId, parseCrumb, priorityFromBuild, queueRefFromLocation, rootListParams, statusFromBuild, subjectFromBuild, toIso } from "./index.js";

const config = {
  baseUrl: "https://jenkins.example.test",
  job: "Folder/API Deploy",
  query: "release",
};

const build = {
  number: 42,
  id: "42",
  url: "https://jenkins.example.test/job/Folder/job/API%20Deploy/42/",
  result: null,
  building: true,
  timestamp: 1767225600000,
  duration: 0,
  estimatedDuration: 600000,
  description: "Deploy release candidate",
  displayName: "#42",
  fullDisplayName: "Folder/API Deploy #42",
  queueId: 99,
  jobPath: "Folder/API Deploy",
  actions: [
    {
      causes: [{ shortDescription: "Started by user Sam", userId: "sam", userName: "Sam" }],
      parameters: [{ name: "ENVIRONMENT", value: "staging" }],
    },
  ],
};

describe("Jenkins build subject mapping", () => {
  it("parses crumbs, paths, and ids", () => {
    expect(parseCrumb("Jenkins-Crumb:abc123")).toEqual({ crumbHeader: "Jenkins-Crumb", crumbValue: "abc123" });
    expect(jobPathToUrlPath("Folder/API Deploy")).toBe("/job/Folder/job/API%20Deploy");
    expect(buildId("Folder/API Deploy", 42)).toBe("jenkins.build:Folder/API Deploy#42");
    expect(parseBuildId("jenkins.build:Folder/API Deploy#42")).toEqual({ jobPath: "Folder/API Deploy", buildRef: "42" });
    expect(parseBuildId("Folder/API Deploy#queue:123")).toEqual({ jobPath: "Folder/API Deploy", buildRef: "queue:123" });
    expect(() => parseBuildId("bad")).toThrow(/expected id/);
  });

  it("maps statuses, labels, assignee, and priority", () => {
    expect(statusFromBuild(build)).toBe("in-progress");
    expect(statusFromBuild({ ...build, building: false, result: "SUCCESS" })).toBe("done");
    expect(statusFromBuild({ ...build, building: false, result: "UNSTABLE" })).toBe("blocked");
    expect(statusFromBuild({ ...build, building: false, result: "FAILURE" })).toBe("cancelled");
    expect(statusFromBuild({ id: "queue:123", jobPath: "Folder/API Deploy", queueUrl: "https://jenkins.example.test/queue/item/123/" })).toBe("ready");
    expect(labelsFromBuild(build)).toEqual(["Folder/API Deploy", "building", "Started by user Sam", "ENVIRONMENT:staging"]);
    expect(assigneeFromBuild(build)).toBe("sam");
    expect(priorityFromBuild(build)).toBe(3);
  });

  it("builds list and create helpers", () => {
    expect(listParams({ limit: 250 })).toEqual({
      tree: "builds[number,url,result,timestamp,duration,estimatedDuration,building,description,fullDisplayName,id,displayName,queueId,actions[causes[*],parameters[name,value]]]{0,100}",
    });
    expect(rootListParams()).toEqual({
      tree: "jobs[name,fullName,url,color,lastBuild[number,url,result,timestamp,duration,estimatedDuration,building,description,fullDisplayName,id,displayName,queueId,actions[causes[*],parameters[name,value]]]]",
    });
    expect(createParameters({ parameters: { ENVIRONMENT: "prod", DRY_RUN: false } })?.toString()).toBe("ENVIRONMENT=prod&DRY_RUN=false");
    expect(queueRefFromLocation("https://jenkins.example.test/queue/item/123/")).toBe("queue:123");
  });

  it("applies filters and dates", () => {
    expect(toIso(1767225600000)).toBe("2026-01-01T00:00:00.000Z");
    expect(matchesFilters(config, build, { labels_all: ["ENVIRONMENT:staging"], assignee: ["sam"] })).toBe(true);
    expect(matchesFilters(config, build, { labels_all: ["ENVIRONMENT:prod"] })).toBe(false);
    expect(matchesFilters(config, build, { status: ["ready"] })).toBe(false);
    expect(matchesFilters(config, build, { updated_since: "2026-02-01T00:00:00.000Z" })).toBe(false);
  });

  it("emits required Animus subject fields", () => {
    expect(subjectFromBuild(config, build)).toMatchObject({
      id: "jenkins.build:Folder/API Deploy#42",
      kind: "jenkins.build",
      title: "Folder/API Deploy #42",
      description: "Deploy release candidate",
      assignee: "sam",
      native_status: "BUILDING",
      status: "in-progress",
      priority: 3,
      labels: ["Folder/API Deploy", "building", "Started by user Sam", "ENVIRONMENT:staging"],
      url: "https://jenkins.example.test/job/Folder/job/API%20Deploy/42/",
    });
  });
});
