import { readSourceJSON } from "./source-json.js";
import { readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { imageIDs, resourceIDs } from "./references.js";
import {
  AdminClient,
  checkPackage,
  digest,
  exportPackage,
  loadPackage,
  projectDocumentPermissions,
  stagePackage,
  validateSource,
  validateSourceFiles,
  verifyStaged,
} from "./migration.js";

try {
  const [command, ...args] = process.argv.slice(2);
  const options = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const key = args[i]!;
    if (
      !["--package", "--source", "--admin-url", "--stage"].includes(key) ||
      options.has(key)
    )
      throw new Error("Unknown or duplicate option");
    if (key === "--stage") options.set(key, "true");
    else {
      const value = args[++i];
      if (!value || value.startsWith("--"))
        throw new Error("Missing option value");
      options.set(key, value);
    }
  }
  const root = options.get("--package");
  if (!root) throw new Error("--package is required");
  let result: unknown;
  if (command === "image-ids" || command === "resource-ids") {
    const path = options.get("--source");
    if (!path) throw new Error("--source is required");
    const source: unknown = await readSourceJSON(path);
    validateSource(source);
    result =
      command === "image-ids"
        ? imageIDs(source)
        : await resourceIDs(source, dirname(resolve(path)));
  } else if (command === "export") {
    const path = options.get("--source");
    if (!path) throw new Error("Use the Go document-migrate exporter");
    const source: unknown = await readSourceJSON(path);
    validateSource(source);
    await exportPackage(source, resolve(root), dirname(resolve(path)));
    result = { status: "exported", problems: await checkPackage(root) };
  } else if (command === "check") {
    const problems = await checkPackage(root);
    result = {
      status: problems.length ? "blocked" : "ready_to_import",
      problems,
      verification_limits: [
        "independent_acl_read_unavailable",
        "user_permission_verification_required",
      ],
    };
    if (problems.length) process.exitCode = 2;
  } else if (
    command === "import" ||
    command === "import-check" ||
    command === "verify" ||
    command === "finalize-check"
  ) {
    const target = options.get("--admin-url");
    if (!target) throw new Error("--admin-url is required");
    const client = new AdminClient(target);
    if (
      command === "import" ||
      command === "import-check" ||
      command === "finalize-check"
    ) {
      const current = options.get("--source");
      if (!current)
        throw new Error(
          "Import must run through the Go command while source tables are locked",
        );
      const source: unknown = await readSourceJSON(current);
      validateSource(source);
      await validateSourceFiles(source, dirname(resolve(current)));
      const manifest = await loadPackage(root);
      if (manifest.source_sha256 !== digest(JSON.stringify(source)))
        throw new Error(
          "Source changed since export; replan without overwriting existing target resources",
        );
      if (command === "import-check") {
        // Local validation only: Go compares this receipt with persistent
        // completed-project fences before allowing any target writes.
        result = {
          target: client.base,
          source_sha256: manifest.source_sha256,
          projects: manifest.projects.map((p) => p.id),
        };
      } else if (command === "finalize-check") {
        const registry = JSON.parse(
          await readFile(resolve(root, "registry.json"), "utf8"),
        );
        if (
          registry.status !== "imported" ||
          registry.instance !== manifest.instance ||
          registry.target !== client.base
        )
          throw new Error("Package has not completed import");
        for (const project of manifest.projects.filter((p) => !p.personal)) {
          const grants = {
            permission_mode: "restricted",
            grants: project.groups.map((id) => ({
              principal_type: "group",
              principal_id: id,
              role: "editor",
            })),
          };
          if (registry.grants?.[project.id] !== digest(JSON.stringify(grants)))
            throw new Error("Missing project permission receipt");
          const documentHash = digest(
            JSON.stringify(projectDocumentPermissions(project)),
          );
          for (const document of manifest.documents.filter(
            (d) => d.project_id === project.id && d.kind === "document",
          ))
            if (registry.document_grants?.[document.id] !== documentHash)
              throw new Error(
                "Missing document management permission receipt; rerun import",
              );
        }
        await verifyStaged(root, client);
        result = {
          target: client.base,
          source_sha256: manifest.source_sha256,
          projects: manifest.projects.map((p) => p.id),
        };
      } else result = await stagePackage(root, client, !options.has("--stage"));
    } else result = await verifyStaged(root, client);
  } else
    throw new Error(
      "Usage: migrate-cli.js export|check|import|verify --package DIR",
    );
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
} catch (error) {
  process.stderr.write(
    (error instanceof Error ? error.message : "Migration failed") + "\n",
  );
  process.exitCode = 1;
}
