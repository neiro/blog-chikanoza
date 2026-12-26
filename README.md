# blog-chikanoza

This Astro site publishes personal stories in Russian and English. Posts live in
[src/data/post](src/data/post). The site builds from versioned source and deploys
through Cloudflare Workers Builds.

## Work on the site

On Windows, keep the working checkout in the Ubuntu file system. Use the Node
version in [.node-version](.node-version) and install dependencies with
`npm ci`. Run `npm run check` and `npm run build` before sending a change to
GitHub.

To build and run the Docker image locally:

```sh
docker compose up --build
```

Open [localhost:8080](http://localhost:8080). The Docker build sends the site
sources and build configuration to the builder. BuildKit caches npm downloads
and the image variants that Astro generates for later builds.

## Save changes to GitHub

Start each change from the current `main` on a separate branch. Stage the files
for that change by name and review `git diff --cached` before you commit. Push
the branch and open a pull request. GitHub Actions runs the build and project
checks on pull requests to `main`.

## Keep public sources and private files separate

Commit the posts and media that are ready to publish, along with site code and
`package-lock.json`. Keep drafts under `drafts/` and original photos, private
notes, or AI inputs under `.local/`. Back up those local files separately.
GitHub stores the files you commit to this public repository.

A future AI integration can read the published Markdown and site assets from
a specific Git revision. Review generated content before moving it into
`src/data/post`. Keep private inputs and generated working files in local
storage.
