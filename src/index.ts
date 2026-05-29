import { definePlugin, PluginKind, type Subject, type SubjectBackend, type SubjectCreateRequest, type SubjectListParams, type SubjectPatch, type SubjectStatus } from "@launchapp-dev/animus-plugin-sdk";

const NAME = "animus-subject-jenkins";
const VERSION = "0.1.0";
const SUBJECT_KIND = "jenkins.build";

interface Config {
  baseUrl: string;
  user?: string;
  token?: string;
  job?: string;
  query?: string;
  crumbHeader?: string;
  crumbValue?: string;
}

interface JenkinsCause {
  shortDescription?: string;
  userId?: string;
  userName?: string;
  upstreamProject?: string;
  upstreamBuild?: number;
}

interface JenkinsAction {
  causes?: JenkinsCause[];
  parameters?: Array<{ name?: string; value?: unknown }>;
}

interface JenkinsBuild {
  number?: number;
  id?: string;
  url?: string;
  result?: string | null;
  building?: boolean;
  timestamp?: number;
  duration?: number;
  estimatedDuration?: number;
  description?: string | null;
  displayName?: string;
  fullDisplayName?: string;
  queueId?: number;
  actions?: JenkinsAction[];
  jobPath?: string;
  queueUrl?: string;
}

interface JenkinsJob {
  name: string;
  fullName?: string;
  url?: string;
  color?: string;
  lastBuild?: JenkinsBuild | null;
}

interface JobListResponse {
  jobs?: JenkinsJob[];
}

interface JobBuildsResponse {
  builds?: JenkinsBuild[];
}

interface ParsedBuildId {
  jobPath: string;
  buildRef: string;
}

function optionalEnv(name: string): string | undefined {
  const raw = process.env[name]?.trim();
  return raw === "" ? undefined : raw;
}

function parseCrumb(raw: string | undefined): { crumbHeader?: string; crumbValue?: string } {
  if (!raw) return {};
  const index = raw.indexOf(":");
  if (index <= 0) throw new Error("JENKINS_CRUMB must be in Header-Name:crumb format");
  return { crumbHeader: raw.slice(0, index).trim(), crumbValue: raw.slice(index + 1).trim() };
}

function readConfig(): Config {
  const baseUrl = optionalEnv("JENKINS_BASE_URL");
  if (!baseUrl) throw new Error("JENKINS_BASE_URL is required");
  return {
    baseUrl: baseUrl.replace(/\/+$/, ""),
    user: optionalEnv("JENKINS_USER"),
    token: optionalEnv("JENKINS_TOKEN"),
    job: optionalEnv("JENKINS_JOB"),
    query: optionalEnv("JENKINS_QUERY"),
    ...parseCrumb(optionalEnv("JENKINS_CRUMB")),
  };
}

function encodeSegment(value: string | number): string {
  return encodeURIComponent(String(value));
}

function jobPathToUrlPath(jobPath: string): string {
  return jobPath.split("/").map((part) => part.trim()).filter(Boolean).map((part) => `/job/${encodeSegment(part)}`).join("");
}

function buildId(jobPath: string, buildRef: string | number): string {
  return `${SUBJECT_KIND}:${jobPath}#${buildRef}`;
}

function parseBuildId(id: string): ParsedBuildId {
  const raw = id.startsWith(`${SUBJECT_KIND}:`) ? id.slice(`${SUBJECT_KIND}:`.length) : id;
  const separator = raw.lastIndexOf("#");
  if (separator <= 0) throw new Error(`expected id '${SUBJECT_KIND}:<job-path>#<build-number>', got '${id}'`);
  const jobPath = raw.slice(0, separator);
  const buildRef = raw.slice(separator + 1);
  if (!jobPath || !/^(\d+|queue:[A-Za-z0-9._:-]+)$/.test(buildRef)) throw new Error(`expected id '${SUBJECT_KIND}:<job-path>#<build-number>', got '${id}'`);
  return { jobPath, buildRef };
}

function toIso(value: number | string | null | undefined): string | undefined {
  if (value === null || value === undefined) return undefined;
  const millis = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(millis) ? new Date(millis).toISOString() : undefined;
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function stringValue(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return String(value);
  return undefined;
}

function firstCause(build: JenkinsBuild): JenkinsCause | undefined {
  return build.actions?.flatMap((action) => action.causes ?? [])[0];
}

function assigneeFromBuild(build: JenkinsBuild): string | undefined {
  const cause = firstCause(build);
  return cause?.userId ?? cause?.userName;
}

function statusFromBuild(build: JenkinsBuild): SubjectStatus {
  if (build.building) return "in-progress";
  if (build.queueUrl || String(build.id ?? "").startsWith("queue:")) return "ready";
  const result = (build.result ?? "").toUpperCase();
  if (!result) return "ready";
  if (result === "SUCCESS") return "done";
  if (result === "UNSTABLE") return "blocked";
  if (["FAILURE", "ABORTED", "NOT_BUILT"].includes(result)) return "cancelled";
  return "ready";
}

function priorityFromBuild(build: JenkinsBuild): number | undefined {
  const status = statusFromBuild(build);
  if (status === "blocked" || status === "cancelled") return 1;
  if (status === "in-progress") return 3;
  if (status === "done") return 5;
  return undefined;
}

function labelsFromBuild(build: JenkinsBuild): string[] {
  const labels = new Set<string>();
  for (const value of [
    build.jobPath,
    build.result,
    build.building ? "building" : undefined,
    firstCause(build)?.shortDescription,
    firstCause(build)?.upstreamProject,
  ]) {
    if (value) labels.add(String(value));
  }
  for (const parameter of build.actions?.flatMap((action) => action.parameters ?? []) ?? []) {
    if (parameter.name && parameter.value !== undefined) labels.add(`${parameter.name}:${String(parameter.value)}`);
  }
  return [...labels];
}

function subjectFromBuild(config: Config, build: JenkinsBuild): Subject {
  const jobPath = build.jobPath ?? config.job ?? "unknown";
  const ref = build.number ?? build.id ?? "queue";
  const created = toIso(build.timestamp) ?? new Date().toISOString();
  const updated = build.duration && build.timestamp ? new Date(build.timestamp + build.duration).toISOString() : created;
  return {
    id: buildId(jobPath, ref),
    kind: SUBJECT_KIND,
    title: build.fullDisplayName ?? `${jobPath} #${ref}`,
    description: build.description ?? firstCause(build)?.shortDescription,
    status: statusFromBuild(build),
    created_at: created,
    updated_at: updated,
    labels: labelsFromBuild({ ...build, jobPath }),
    assignee: assigneeFromBuild(build),
    url: build.url ?? build.queueUrl,
    native_status: build.result ?? (build.building ? "BUILDING" : build.queueUrl ? "QUEUED" : undefined),
    priority: priorityFromBuild(build),
    custom: {
      number: build.number,
      id: build.id,
      result: build.result,
      building: build.building,
      timestamp: build.timestamp,
      duration: build.duration,
      estimatedDuration: build.estimatedDuration,
      queueId: build.queueId,
      queueUrl: build.queueUrl,
      jobPath,
      actions: build.actions,
    },
  };
}

function matchesFilters(config: Config, build: JenkinsBuild, params: SubjectListParams): boolean {
  const subject = subjectFromBuild(config, build);
  if (config.query) {
    const needle = config.query.toLowerCase();
    const haystack = `${subject.title} ${subject.description ?? ""} ${(subject.labels ?? []).join(" ")}`.toLowerCase();
    if (!haystack.includes(needle)) return false;
  }
  if (params.status && params.status.length > 0 && !params.status.includes(subject.status)) return false;
  if (params.assignee && params.assignee.length > 0 && (!subject.assignee || !params.assignee.includes(subject.assignee))) return false;
  const labels = new Set(subject.labels ?? []);
  if (params.labels_all && !params.labels_all.every((label) => labels.has(label))) return false;
  if (params.labels_any && params.labels_any.length > 0 && !params.labels_any.some((label) => labels.has(label))) return false;
  if (params.updated_since && new Date(subject.updated_at) < new Date(params.updated_since)) return false;
  return true;
}

function buildQueryTree(limit: number): string {
  const buildFields = "number,url,result,timestamp,duration,estimatedDuration,building,description,fullDisplayName,id,displayName,queueId,actions[causes[*],parameters[name,value]]";
  return `builds[${buildFields}]{0,${limit}}`;
}

function listParams(params: SubjectListParams): Record<string, string> {
  const limit = Math.max(1, Math.min(params.limit ?? 25, 100));
  return { tree: buildQueryTree(limit) };
}

function rootListParams(): Record<string, string> {
  return { tree: "jobs[name,fullName,url,color,lastBuild[number,url,result,timestamp,duration,estimatedDuration,building,description,fullDisplayName,id,displayName,queueId,actions[causes[*],parameters[name,value]]]]" };
}

function createParameters(custom: Record<string, unknown> | undefined): URLSearchParams | undefined {
  const params = objectValue(custom?.parameters);
  if (!params) return undefined;
  const body = new URLSearchParams();
  for (const [key, raw] of Object.entries(params)) {
    const value = stringValue(raw);
    if (value !== undefined) body.set(key, value);
  }
  return [...body.keys()].length > 0 ? body : undefined;
}

function queueRefFromLocation(location: string | null): string {
  if (!location) return "queue:unknown";
  const match = /\/queue\/item\/([^/]+)\/?/.exec(location);
  return `queue:${match?.[1] ?? "unknown"}`;
}

class JenkinsClient {
  constructor(private readonly config: Config) {}

  headers(init: RequestInit = {}): Headers {
    const headers = new Headers(init.headers);
    headers.set("Accept", "application/json");
    if (this.config.user && this.config.token) {
      headers.set("Authorization", `Basic ${Buffer.from(`${this.config.user}:${this.config.token}`).toString("base64")}`);
    }
    if (this.config.crumbHeader && this.config.crumbValue) headers.set(this.config.crumbHeader, this.config.crumbValue);
    return headers;
  }

  async request<T>(path: string, init: RequestInit = {}, params: Record<string, string | undefined> = {}): Promise<T> {
    const url = new URL(`${this.config.baseUrl}${path}`);
    for (const [key, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(key, value);
    const response = await fetch(url, { ...init, headers: this.headers(init) });
    const text = await response.text();
    if (!response.ok) throw new Error(`Jenkins API ${response.status} ${response.statusText}: ${text.slice(0, 500)}`);
    if (!text) return undefined as T;
    return JSON.parse(text) as T;
  }

  async post(path: string, body?: URLSearchParams): Promise<{ location: string | null; text: string }> {
    const headers = this.headers();
    if (body) headers.set("Content-Type", "application/x-www-form-urlencoded");
    const response = await fetch(`${this.config.baseUrl}${path}`, {
      method: "POST",
      headers,
      body,
      redirect: "manual",
    });
    const text = await response.text();
    if (!(response.ok || (response.status >= 300 && response.status < 400))) throw new Error(`Jenkins API ${response.status} ${response.statusText}: ${text.slice(0, 500)}`);
    return { location: response.headers.get("location"), text };
  }

  async list(params: SubjectListParams): Promise<JenkinsBuild[]> {
    if (this.config.job) {
      const response = await this.request<JobBuildsResponse>(`${jobPathToUrlPath(this.config.job)}/api/json`, {}, listParams(params));
      return (response.builds ?? []).map((build) => ({ ...build, jobPath: this.config.job }));
    }
    const response = await this.request<JobListResponse>("/api/json", {}, rootListParams());
    return (response.jobs ?? []).flatMap((job) => job.lastBuild ? [{ ...job.lastBuild, jobPath: job.fullName ?? job.name }] : []);
  }

  async get(parsed: ParsedBuildId): Promise<JenkinsBuild> {
    if (parsed.buildRef.startsWith("queue:")) {
      return {
        id: parsed.buildRef,
        jobPath: parsed.jobPath,
        queueUrl: `${this.config.baseUrl}/queue/item/${encodeSegment(parsed.buildRef.slice("queue:".length))}/`,
      };
    }
    return {
      ...(await this.request<JenkinsBuild>(`${jobPathToUrlPath(parsed.jobPath)}/${encodeSegment(parsed.buildRef)}/api/json`)),
      jobPath: parsed.jobPath,
    };
  }

  async create(params: SubjectCreateRequest): Promise<JenkinsBuild> {
    const custom = params.custom ?? {};
    const jobPath = stringValue(custom.job) ?? this.config.job;
    if (!jobPath) throw new Error("JENKINS_JOB or custom.job is required to trigger a build");
    const parameters = createParameters(custom);
    const path = `${jobPathToUrlPath(jobPath)}/${parameters ? "buildWithParameters" : "build"}`;
    const result = await this.post(path, parameters);
    const queueRef = queueRefFromLocation(result.location);
    return {
      id: queueRef,
      jobPath,
      queueUrl: result.location ?? undefined,
      description: params.description,
      displayName: params.title,
      fullDisplayName: `${jobPath} ${queueRef}`,
      timestamp: Date.now(),
    };
  }

  async stop(parsed: ParsedBuildId): Promise<JenkinsBuild> {
    if (parsed.buildRef.startsWith("queue:")) return this.get(parsed);
    await this.post(`${jobPathToUrlPath(parsed.jobPath)}/${encodeSegment(parsed.buildRef)}/stop`);
    return this.get(parsed);
  }
}

function buildBackend(): SubjectBackend {
  let cached: { client: JenkinsClient; config: Config } | null = null;
  const runtime = (): { client: JenkinsClient; config: Config } => {
    if (!cached) {
      const config = readConfig();
      cached = { client: new JenkinsClient(config), config };
    }
    return cached;
  };
  return {
    async list(params) {
      const { client, config } = runtime();
      const result = await client.list(params);
      return {
        subjects: result.filter((build) => matchesFilters(config, build, params)).map((build) => subjectFromBuild(config, build)),
        next_cursor: null,
        fetched_at: new Date().toISOString(),
      };
    },
    async get(params) {
      const { client, config } = runtime();
      return subjectFromBuild(config, await client.get(parseBuildId(params.id)));
    },
    async create(params) {
      const { client, config } = runtime();
      return subjectFromBuild(config, await client.create(params));
    },
    async update(params) {
      const { client, config } = runtime();
      const parsed = parseBuildId(params.id);
      const build = params.patch.status === "cancelled" || params.patch.custom?.stop === true ? await client.stop(parsed) : await client.get(parsed);
      return subjectFromBuild(config, build);
    },
    async status(params) {
      const { client, config } = runtime();
      const parsed = parseBuildId(params.id);
      const build = params.status === "cancelled" ? await client.stop(parsed) : await client.get(parsed);
      return subjectFromBuild(config, build);
    },
    schema() {
      return {
        kinds: [SUBJECT_KIND],
        status_values: ["ready", "in-progress", "blocked", "done", "cancelled"],
        supports_watch: false,
        supports_create: true,
        supports_pagination: false,
        native_status_values: ["QUEUED", "BUILDING", "SUCCESS", "UNSTABLE", "FAILURE", "ABORTED", "NOT_BUILT"],
        status_dispatch_hints: [
          { native_status: "QUEUED", status: "ready" },
          { native_status: "BUILDING", status: "in-progress" },
          { native_status: "SUCCESS", status: "done" },
          { native_status: "UNSTABLE", status: "blocked" },
          { native_status: "FAILURE", status: "cancelled" },
          { native_status: "ABORTED", status: "cancelled" },
        ],
        custom_fields: ["number", "id", "result", "building", "timestamp", "duration", "estimatedDuration", "queueId", "queueUrl", "jobPath", "actions"],
      };
    },
    async health() {
      try {
        const { client } = runtime();
        await client.request<Record<string, unknown>>("/api/json");
        return { status: "healthy", uptime_ms: null, memory_usage_bytes: null, last_error: null };
      } catch (err) {
        return { status: "unhealthy", uptime_ms: null, memory_usage_bytes: null, last_error: String(err) };
      }
    },
  };
}

export { JenkinsClient, assigneeFromBuild, buildId, createParameters, jobPathToUrlPath, labelsFromBuild, listParams, matchesFilters, parseBuildId, parseCrumb, priorityFromBuild, queueRefFromLocation, rootListParams, statusFromBuild, subjectFromBuild, toIso };

const plugin = definePlugin({
  kind: PluginKind.SubjectBackend,
  name: NAME,
  version: VERSION,
  description: "Jenkins builds subject backend plugin for Animus",
  subject_kinds: [SUBJECT_KIND],
  env_required: [
    { name: "JENKINS_BASE_URL", description: "Jenkins base URL.", required: true },
    { name: "JENKINS_USER", description: "Optional Jenkins username for basic auth.", required: false },
    { name: "JENKINS_TOKEN", description: "Optional Jenkins API token or password for basic auth.", required: false, sensitive: true },
    { name: "JENKINS_JOB", description: "Optional Jenkins job path to list and trigger, using slash separators for folders.", required: false },
    { name: "JENKINS_QUERY", description: "Optional local text query applied to list calls.", required: false },
    { name: "JENKINS_CRUMB", description: "Optional CSRF crumb header value in Header-Name:crumb format.", required: false, sensitive: true },
  ],
  impl: buildBackend(),
});

function isDirectRun(): boolean {
  const entry = process.argv[1] ?? "";
  return entry.endsWith("index.cjs") || entry.endsWith("index.js") || entry.endsWith(NAME);
}

if (isDirectRun()) {
  plugin.run().catch((err) => {
    process.stderr.write(`[${NAME}] fatal: ${String(err)}\n`);
    process.exit(1);
  });
}
