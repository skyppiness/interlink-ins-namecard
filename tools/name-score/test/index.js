// Node 22 treats `node --test tools/name-score/test/` as a module path, not a folder to search, and loads this
// file for the folder. It loads the real tests, so that the documented command works as written.
Promise.all([import('./score.test.mjs'), import('./acceptance.test.mjs'), import('./acceptance13.test.mjs'), import('./acceptance14.test.mjs')]).catch(err => { console.error(err); process.exitCode = 1; });
