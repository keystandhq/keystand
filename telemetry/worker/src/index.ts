// keystand-telemetry's entry point (docs/telemetry.md). The Workers runtime treats every named export of the main
// module as an entry point and refuses one that isn't a handler, so this file exports the handlers only; the logic is
// in receiver.ts.
import { worker } from "./receiver.ts";

export default worker;
