// One build command for every target (cross-platform; no shell features). Inputs come only from
// deploy/, outputs go only to build/<name>/ (gitignored).
//   npm run build                                   deploy/environments/local.env
//   npm run build -- deploy/environments/<name>.env
// Targets (UNIFIED_SOCIAL_TARGET in the file):
//   local        build/<name>/web/                  served by `npm run serve`
//   single-host  build/<name>/web/ + unified-social.env (systemd EnvironmentFile)
//   kubernetes   build/<name>/web/ (copy to S3) + kubernetes/ (kubectl apply -f)
// The backend image is the same for every environment:
//   docker build -f deploy/docker/Dockerfile -t <UNIFIED_SOCIAL_IMAGE> .
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import {
  fillTemplate,
  kubernetesVars,
  parseEnv,
  planBuild,
  singleHostEnvFile,
} from "./deploy-config.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const deployDir = path.join(root, "deploy");

// The UI path and API host come only from the environment file, never from the shell.
delete process.env.VITE_BASE_PATH;
delete process.env.VITE_API_BASE_URL;

const file = process.argv[2] ?? path.join(deployDir, "environments", "local.env");
const name = path.basename(file).replace(/\.env$/, "");
const plan = planBuild(parseEnv(fs.readFileSync(file, "utf8")));
if (name === "local" && plan.target !== "local")
  throw new Error("build/local is the local build; give this environment file another name");

const outDir = path.join(root, "build", name);
const webDir = path.join(outDir, "web");
fs.rmSync(outDir, { recursive: true, force: true });
await build({
  root: path.join(root, "packages", "web"),
  base: plan.basePath,
  logLevel: "warn",
  build: { outDir: webDir, emptyOutDir: true },
});

const rel = path.relative(root, outDir);
if (plan.target === "local") {
  console.log(`Built ${rel}/web for local use. Start it with \`npm run serve\`.`);
} else if (plan.target === "single-host") {
  fs.writeFileSync(path.join(outDir, "unified-social.env"), singleHostEnvFile(plan, webDir));
  console.log(`Built ${rel}/ for ${plan.internetUrl}
  Use ${rel}/unified-social.env as the systemd EnvironmentFile (it points at ${rel}/web).`);
} else {
  fs.writeFileSync(
    path.join(webDir, "config.json"),
    JSON.stringify({ apiBaseUrl: plan.internetUrl }, null, 2) + "\n",
  );
  const k8sOut = path.join(outDir, "kubernetes");
  fs.mkdirSync(k8sOut);
  const vars = kubernetesVars(plan);
  for (const f of fs.readdirSync(path.join(deployDir, "kubernetes"))) {
    const text = fs.readFileSync(path.join(deployDir, "kubernetes", f), "utf8");
    fs.writeFileSync(path.join(k8sOut, f), fillTemplate(text, vars));
  }
  console.log(`Built ${rel}/ for ${plan.uiUrl}
  Frontend: copy ${rel}/web/ to the S3 prefix ${plan.basePath}
  Image:    docker build -f deploy/docker/Dockerfile -t ${plan.image} .  (then push)
  Backend:  kubectl apply -f ${rel}/kubernetes/`);
}
