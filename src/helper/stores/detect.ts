// Tools Keystand detects but doesn't write to (kgstores/detect.py): shown by `keystand stores` with how they get keys.
// authsome: no non-interactive store command; `authsome onboard` imports keys from .env files, then `authsome run --
// cmd` injects them. So deliver with the env store, then run `authsome onboard`.
// OneCLI: keys are added in its dashboard (or `onecli vaults items add`); not wired as a store yet.
import { Caps, type KeyCtx, type Pointer, type Secret, Store, StoreError, StoreStatus } from "./base.ts";

export class Detect extends Store {
  static override caps = new Caps({ detect_only: true });
  static probe: string[] = [];

  override async status(): Promise<StoreStatus> {
    if (!(await this.which())) return this.notInstalled();
    try {
      await this.cli([...(this.constructor as typeof Detect).probe], { timeout: 10 });
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      return new StoreStatus(true, false, `installed; ${e.kind}`, this.cls.loginHint);
    }
    return new StoreStatus(true, true, "installed (detect only; Keystand doesn't write here)");
  }

  override store(_ctx: KeyCtx, _secret: Secret): Promise<Pointer> {
    return Promise.reject(new StoreError(`${this.name}: ${this.cls.consumes}`, { kind: "unsupported" }));
  }
}

export class AuthsomeDetect extends Detect {
  static override storeName = "authsome";
  static override title = "authsome (detect only)";
  static override binary = "authsome";
  static override probe = ["--version"];
  static override verifiedDocs = true;
  static override docs = "https://authsome.ai/docs/reference/cli.md";
  static override installHint = "pip install authsome";
  static override consumes =
    "authsome reads keys from .env on `authsome onboard`: deliver with --to env, then run `authsome onboard`";
}

export class OnecliDetect extends Detect {
  static override storeName = "onecli";
  static override title = "OneCLI (detect only)";
  static override binary = "onecli";
  static override probe = ["status"];
  static override verifiedDocs = true;
  static override docs = "https://onecli.sh/docs/cli/onecli-cli.md";
  static override installHint = "see https://github.com/onecli/onecli";
  static override loginHint = "run `onecli login`";
  static override consumes =
    "OneCLI holds keys in its own vault (dashboard or `onecli vaults items add`); agents use `onecli exec -- cmd`";
}

export const STORES = [AuthsomeDetect, OnecliDetect];
