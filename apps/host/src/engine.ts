// How Node loads the engine. The engine's files import each other without an extension (`from
// './System'`), as the page's bundler resolves them, and Node resolves no such import by itself. So
// before the first of them is loaded, this file registers a hook that tries a relative import that names
// no file again with `.ts` added, and then with `.js`, which is what the generated modules of
// `packages/engine/wasm` are. Node takes the types off a `.ts` file as it loads it, so there is no build.
//
// The hook reaches only what is loaded after it was registered. So this package imports the engine's
// types where it likes, which are gone before Node sees them, and loads the engine's code through the
// functions here, at the moment a command needs it: `mv-host --help` and `mv-host status` load none.

import { registerHooks } from 'node:module';

/** The extensions tried, in turn, for a relative import that names no file. */
const EXTENSIONS = ['.ts', '.js'];

/** Whether the hook is registered. */
let registered = false;

/**
 * Registers the hook, once. Whoever is about to load a file of the engine with `import()` calls this
 * first. It changes nothing for an import that Node resolves by itself.
 */
export function engineImports(): void {
  if (registered) return;
  registered = true;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      try {
        return nextResolve(specifier, context);
      } catch (error) {
        const missing = (thrown: unknown): boolean =>
          typeof thrown === 'object' && thrown !== null && 'code' in thrown && thrown.code === 'ERR_MODULE_NOT_FOUND';
        if (!missing(error) || !/^\.{1,2}\//.test(specifier)) throw error;
        for (const extension of EXTENSIONS) {
          try {
            return nextResolve(specifier + extension, context);
          } catch (again) {
            if (!missing(again)) throw again;
          }
        }
        throw error;
      }
    },
  });
}

/** The engine's host world: `createHostWorld` of `packages/engine/createHostWorld.ts`, loaded when first asked for. */
export async function hostWorld(): Promise<typeof import('../../../packages/engine/createHostWorld.ts')> {
  engineImports();
  return await import('../../../packages/engine/createHostWorld.ts');
}

/** What a block's folder means: `packages/engine/extras/host/HostFolder.ts`, loaded when first asked for. */
export async function blockFolder(): Promise<typeof import('../../../packages/engine/extras/host/HostFolder.ts')> {
  engineImports();
  return await import('../../../packages/engine/extras/host/HostFolder.ts');
}

/** The check of a program's outside: `packages/engine/sandbox/hostside/OutsideCheck.ts`, loaded when first asked for. */
export async function outsideCheck(): Promise<typeof import('../../../packages/engine/sandbox/hostside/OutsideCheck.ts')> {
  engineImports();
  return await import('../../../packages/engine/sandbox/hostside/OutsideCheck.ts');
}

/** What runs a program's host half in its child process: `packages/engine/sandbox/hostside/HostProgram.ts`, loaded when first asked for. */
export async function hostProgram(): Promise<typeof import('../../../packages/engine/sandbox/hostside/HostProgram.ts')> {
  engineImports();
  return await import('../../../packages/engine/sandbox/hostside/HostProgram.ts');
}
