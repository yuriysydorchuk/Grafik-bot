// Resolve hook for `node --test`: the sources use bundler-style extensionless
// imports (esbuild resolves them at build time); raw Node ESM needs the .ts
// suffix, so retry failed relative resolutions with ".ts" / "/index.ts".
import { registerHooks } from "node:module";

// Пояс процесу = пояс БД (як у src/index.ts): CI крутиться в UTC, тести мають бачити Warsaw.
process.env.TZ = "Europe/Warsaw";
// Журнал дій панелі (services/adminActivity.ts) у тестах вимкнено: відкладений запис пачки
// дописував би рядки вже після завершення тесту.
process.env.ACTIVITY_LOG_ENABLED ??= "0";

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (specifier.startsWith("./") || specifier.startsWith("../")) {
        for (const suffix of [".ts", "/index.ts"]) {
          try { return nextResolve(specifier + suffix, context); } catch { /* keep trying */ }
        }
      }
      throw err;
    }
  },
});
