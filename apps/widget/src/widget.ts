import { mountWidget } from "./launcher.ts";
import { scriptConfig, whenBody } from "./script.ts";

const config = scriptConfig();
if (config) whenBody(() => mountWidget(config));
