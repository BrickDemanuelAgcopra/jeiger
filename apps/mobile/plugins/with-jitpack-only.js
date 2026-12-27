/**
 * Libraries published only on JitPack are asked for there and nowhere else
 * (TASK-226).
 *
 * `expo-blur` needs `com.github.Dimezis:BlurView`, which Maven Central does not
 * have. Gradle asks the repositories in order and moves on after a 404, but a
 * 429 ("Too Many Requests") from Maven Central ends the build: EAS builds 4 and 5
 * (2026-12-27) both stopped there. `exclusiveContent` ties the group to JitPack,
 * so no other repository is asked for it. By exact group, never `com.github.*`:
 * Glide and others use that prefix on Maven Central.
 */

const { withProjectBuildGradle } = require('@expo/config-plugins');

const MARKER = '// @jeiger/jitpack-only';

/** Groups that exist on JitPack only. */
const GROUPS = ['com.github.Dimezis'];

const BLOCK = `
    exclusiveContent { ${MARKER}
      forRepository { maven { url 'https://www.jitpack.io' } }
      filter {
${GROUPS.map((group) => `        includeGroup '${group}'`).join('\n')}
      }
    }`;

/** The root build file's shared repositories gain the block, once. */
function patchProjectGradle(source) {
  if (source.includes(MARKER)) return source;
  const match = /allprojects\s*\{\s*repositories\s*\{/u.exec(source);
  if (match === null) throw new Error('with-jitpack-only: no allprojects.repositories block');
  const at = match.index + match[0].length;
  return `${source.slice(0, at)}${BLOCK}${source.slice(at)}`;
}

function withJitpackOnly(config) {
  return withProjectBuildGradle(config, (mod) => {
    mod.modResults.contents = patchProjectGradle(mod.modResults.contents);
    return mod;
  });
}

module.exports = withJitpackOnly;
module.exports.default = withJitpackOnly;
module.exports.patchProjectGradle = patchProjectGradle;
module.exports.MARKER = MARKER;
