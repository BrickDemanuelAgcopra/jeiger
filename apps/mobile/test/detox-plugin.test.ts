/**
 * `plugins/with-detox.js` (P73) — Detox's Android wiring, restated for SDK 57.
 *
 * Run against the Gradle files the SDK 57 prebuild writes (reduced to the
 * blocks the plugin anchors on), the patch must put each line where Detox's
 * project-setup guide puts it, and be **idempotent**: a prebuild without
 * `--clean` applies plugins to a file they already patched.
 */

/*
 * `require`, not `import`: the plugin is CommonJS because Expo's config
 * pipeline `require()`s it, and it ships no type declarations.
 */
const plugin = require('../plugins/with-detox') as {
  (config: object, props?: { profile?: string }): object;
  patchAppGradle: (source: string) => string;
  patchProjectGradle: (source: string) => string;
  detoxTestSource: (packageName: string) => string;
  MARKER: string;
};

const APP_GRADLE = `react {
    bundleCommand = "export:embed"
}

android {
    defaultConfig {
        applicationId 'com.jeiger.consumer'
        versionCode 1
    }
    signingConfigs {
        debug {
            storeFile file('debug.keystore')
        }
    }
    buildTypes {
        debug {
            signingConfig signingConfigs.debug
        }
        release {
            signingConfig signingConfigs.debug
            proguardFiles getDefaultProguardFile("proguard-android.txt"), "proguard-rules.pro"
        }
    }
}

dependencies {
    implementation("com.facebook.react:react-android")
}
`;

const PROJECT_GRADLE = `buildscript {
  repositories {
    google()
  }
}

allprojects {
  repositories {
    google()
    mavenCentral()
  }
}
`;

/** The block a line landed in: the nearest `name {` opened before it and not closed. */
function blockOf(source: string, needle: string): string {
  const at = source.indexOf(needle);
  expect(at).toBeGreaterThan(-1);
  const before = source.slice(0, at);
  const open = [...before.matchAll(/(\w+)\s*\{/gu)];
  let depth = 0;
  for (let index = open.length - 1; index >= 0; index -= 1) {
    const match = open[index];
    if (match?.index === undefined) continue;
    const tail = before.slice(match.index);
    depth = (tail.match(/\}/gu) ?? []).length - ((tail.match(/\{/gu) ?? []).length - 1);
    if (depth <= 0) return match[1] ?? '';
  }
  return '';
}

describe('with-detox', () => {
  it('declares the runner and the test build type in defaultConfig', () => {
    const patched = plugin.patchAppGradle(APP_GRADLE);
    expect(
      blockOf(patched, "testInstrumentationRunner 'androidx.test.runner.AndroidJUnitRunner'"),
    ).toBe('defaultConfig');
    expect(blockOf(patched, "testBuildType System.getProperty('testBuildType', 'debug')")).toBe(
      'defaultConfig',
    );
  });

  it('keeps Detox’s classes in a minified release and adds it to the test classpath only', () => {
    const patched = plugin.patchAppGradle(APP_GRADLE);
    expect(blockOf(patched, 'detox/android/detox/proguard-rules-app.pro')).toBe('release');
    expect(blockOf(patched, "androidTestImplementation('com.wix:detox:+')")).toBe('dependencies');
    // Never `implementation`: Detox must not reach the app a person installs.
    expect(patched).not.toMatch(/^\s*implementation\(['"]com\.wix:detox/mu);
  });

  it('adds the Detox Maven repository to every project', () => {
    const patched = plugin.patchProjectGradle(PROJECT_GRADLE);
    // First in `allprojects.repositories` — not the buildscript's, which only resolves plugins.
    expect(patched).toMatch(
      /allprojects \{\s*repositories \{\s*maven \{ url\("\$rootDir\/\.\.\/node_modules\/detox\/Detox-android"\) \}/u,
    );
    expect(patched.indexOf('Detox-android')).toBeGreaterThan(patched.indexOf('allprojects'));
  });

  it('is idempotent — a second prebuild adds nothing', () => {
    const app = plugin.patchAppGradle(APP_GRADLE);
    const project = plugin.patchProjectGradle(PROJECT_GRADLE);
    expect(plugin.patchAppGradle(app)).toBe(app);
    expect(plugin.patchProjectGradle(project)).toBe(project);
    expect(app.split(plugin.MARKER)).toHaveLength(6); // five lines, each marked once
  });

  it('embeds the bundle in a debug APK only when a build asks for it (P87f)', () => {
    const patched = plugin.patchAppGradle(APP_GRADLE);
    const line =
      "debuggableVariants = System.getProperty('detoxEmbedBundle') == 'true' ? [] : ['debug']";
    expect(blockOf(patched, line)).toBe('react');
    // The fallback is React Native's own default, so a build without the
    // property is the build it always was.
    expect(line.endsWith(": ['debug']")).toBe(true);
  });

  it('leaves a build a person installs untouched: production and preview (TASK-226)', () => {
    // A config plugin registers its edits as `mods` on the object it is handed
    // (and returns that same object), so what tells the profiles apart is
    // whether any Android mod was registered — not the object's identity.
    const modsAfter = (profile: string): unknown =>
      (plugin({ name: 'JEIGER', slug: 'jeiger' }, { profile }) as { mods?: unknown }).mods;
    expect(modsAfter('production')).toBeUndefined();
    expect(modsAfter('preview')).toBeUndefined();
    expect(modsAfter('development')).toMatchObject({
      android: { appBuildGradle: expect.any(Function), projectBuildGradle: expect.any(Function) },
    });
  });

  it('refuses a template it does not recognise rather than guessing', () => {
    expect(() => plugin.patchAppGradle('android {}')).toThrow(/defaultConfig/u);
    expect(() => plugin.patchProjectGradle('buildscript {}')).toThrow(/allprojects/u);
  });

  it('writes the DetoxTest class in the app’s package, against its MainActivity', () => {
    const source = plugin.detoxTestSource('com.jeiger.consumer');
    expect(source).toMatch(/^package com\.jeiger\.consumer;/u);
    expect(source).toContain('ActivityTestRule<MainActivity>');
    expect(source).toContain('Detox.runTests(mActivityRule, detoxConfig);');
  });
});
