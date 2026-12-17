import type { TaskKind } from "./types";

// Build workflows are fixed templates owned by JARVIS. The AI never writes anything under .github/.

export const WORKFLOW_FILE = "jarvis-build.yml";
export const WORKFLOW_PATH = `.github/workflows/${WORKFLOW_FILE}`;

const ANDROID_WORKFLOW = `name: JARVIS Build
on:
  workflow_dispatch:
permissions:
  contents: read
jobs:
  build:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-java@v4
        with:
          distribution: temurin
          java-version: "17"
      - uses: gradle/actions/setup-gradle@v4
        with:
          gradle-version: "8.9"
      - name: Build debug APK
        run: gradle assembleDebug --no-daemon --stacktrace
      - uses: actions/upload-artifact@v4
        with:
          name: app-debug-apk
          path: "**/build/outputs/apk/debug/*.apk"
          if-no-files-found: error
          retention-days: 7
`;

const WEB_WORKFLOW = `name: JARVIS Build
on:
  workflow_dispatch:
permissions:
  contents: read
jobs:
  build:
    runs-on: ubuntu-latest
    timeout-minutes: 20
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: "20"
      - name: Install dependencies
        run: npm install --no-audit --no-fund
      - name: Build
        run: npm run build --if-present
      - name: Test
        run: npm test --if-present
      - uses: actions/upload-artifact@v4
        with:
          name: web-build
          path: |
            dist
            build
            out
          if-no-files-found: ignore
          retention-days: 7
`;

export function workflowFor(kind: TaskKind): string | null {
  if (kind === "android_app") return ANDROID_WORKFLOW;
  if (kind === "web_app") return WEB_WORKFLOW;
  return null;
}

export const ARTIFACT_NAME: Partial<Record<TaskKind, string>> = {
  android_app: "app-debug-apk",
  web_app: "web-build",
};

export const ANDROID_GITIGNORE = `*.iml
.gradle/
/local.properties
/.idea/
.DS_Store
build/
/captures
.externalNativeBuild
.cxx
*.apk
*.aab
`;

export const NODE_GITIGNORE = `node_modules/
dist/
build/
out/
.next/
.env
.env.*
!.env.example
.DS_Store
`;

// Versions proven to build in CI (the JARVIS app itself uses exactly these).
export const ANDROID_CONSTRAINTS = `Android project constraints (these versions are known to build):
- Gradle 8.9 is installed by CI. Do NOT create gradlew, gradle-wrapper.properties or any wrapper files.
- Kotlin DSL only. Root settings.gradle.kts must declare pluginManagement and dependencyResolutionManagement repositories google() and mavenCentral(), and include(":app").
- Root build.gradle.kts plugins block (apply false): com.android.application 8.5.2, org.jetbrains.kotlin.android 2.0.20, org.jetbrains.kotlin.plugin.compose 2.0.20.
- app/build.gradle.kts applies those three plugins; compileSdk 34, minSdk 26, targetSdk 34, Java and Kotlin jvmTarget 17, buildFeatures { compose = true }.
- Compose via platform("androidx.compose:compose-bom:2024.09.02") with ui, ui-graphics, ui-tooling-preview and material3. Also androidx.core:core-ktx:1.13.1, androidx.lifecycle:lifecycle-runtime-ktx:2.8.6, lifecycle-viewmodel-compose:2.8.6, androidx.activity:activity-compose:1.9.2, androidx.navigation:navigation-compose:2.8.0. Add material-icons-extended only if icons beyond the basics are needed.
- gradle.properties must contain android.useAndroidX=true.
- AndroidManifest.xml declares the launcher activity with android:exported="true". No launcher icon resources are required.
- Every Kotlin file needs a correct package statement and all imports. Only use APIs that exist in the versions above.`;

export const WEB_CONSTRAINTS = `Web project constraints:
- Node 20 and npm. package.json must define a "build" script that works with npm install alone.
- Keep dependencies minimal and use real, stable versions that exist on npm.
- Do not commit lockfiles or node_modules.`;
