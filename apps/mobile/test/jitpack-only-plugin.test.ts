/**
 * `plugins/with-jitpack-only.js` (TASK-226): BlurView's group is tied to
 * JitPack, ahead of the shared repositories, once.
 */
const plugin = require('../plugins/with-jitpack-only') as {
  patchProjectGradle: (source: string) => string;
  MARKER: string;
};

const PROJECT_GRADLE = `allprojects {
  repositories {
    google()
    mavenCentral()
    maven { url 'https://www.jitpack.io' }
  }
}
`;

describe('with-jitpack-only', () => {
  it('ties the group to JitPack inside the shared repositories', () => {
    const patched = plugin.patchProjectGradle(PROJECT_GRADLE);
    expect(patched).toMatch(
      /repositories \{\s*exclusiveContent \{[\s\S]*jitpack\.io[\s\S]*includeGroup 'com\.github\.Dimezis'[\s\S]*google\(\)/u,
    );
  });

  it('changes nothing the second time', () => {
    const once = plugin.patchProjectGradle(PROJECT_GRADLE);
    expect(plugin.patchProjectGradle(once)).toBe(once);
  });

  it('says so when the template has moved', () => {
    expect(() => plugin.patchProjectGradle('plugins {}')).toThrow('no allprojects.repositories');
  });
});
