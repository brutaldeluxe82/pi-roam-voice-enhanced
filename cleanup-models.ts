// The models a person can pick for transcription cleanup (`VoiceModels`): every chat model the Pi's model providers
// offer new sessions in Global, read as the server so any signed-in person sees them, without any credential.

import {
	allow,
	constant,
	deny,
	type FacetHost,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	type Reference,
	until,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { type CleanupModelGroup, VoiceModels } from "./contract.ts";

const NOT_PERSON = deny("pi-roam-voice-enhanced: cleanup models are read as a signed-in person");

/** Serves `VoiceModels` on the server's `host`. */
export function serveCleanupModels(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		VoiceModels,
		(_params, _principal, _admitted, self) => {
			const runtime = self.registry(ServerRuntime);
			return {
				list: async (_args, ctx) =>
					runtime.value.host.root(async (server) => {
						let models: Reference<typeof SessionModels> | undefined;
						try {
							models = await server.get(SessionModels, { workspace: PI_WORKSPACE, agents: "new" });
							await until(models.complete, (complete) => complete, server);
							const rows = await withTicks(models, "worker")!.list({ query: undefined }, server);
							return rows.map(
								(row): CleanupModelGroup => ({
									provider: row.provider,
									name: row.name,
									providerName: row.providerName,
									models: row.models.map((model) => ({
										model: model.model,
										name: model.name,
										reasoning: model.reasoning,
										thinkingLevels: model.thinkingLevels,
									})),
								}),
							);
						} finally {
							models?.release();
						}
					}, ctx),
			};
		},
		{ admit: (_params, principal) => constant(principal.kind === "person" ? allow({}) : NOT_PERSON) },
	);
}
