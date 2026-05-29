# animus-subject-jenkins

Jenkins build subject backend for Animus.

## Install

```bash
animus plugin install launchapp-dev/animus-subject-jenkins --signature-policy strict
```

## Configuration

Required environment:

- `JENKINS_BASE_URL`

Optional environment:

- `JENKINS_USER` and `JENKINS_TOKEN` enable basic auth.
- `JENKINS_JOB` scopes list/create calls to a job path such as
  `Folder/API Deploy`.
- `JENKINS_QUERY` applies a local text query to list calls.
- `JENKINS_CRUMB` supplies a CSRF crumb as `Header-Name:crumb`.

## Subject Kind

This plugin serves `jenkins.build` subjects. Subject ids are shaped as:

```text
jenkins.build:Folder/API Deploy#42
```

The plugin lists builds from a configured job or the root jobs' last builds,
reads build details, triggers builds, and stops running builds when status is
set to `cancelled`. Build causes, queue location, result, duration, timestamp,
and job metadata are preserved in `custom`.
