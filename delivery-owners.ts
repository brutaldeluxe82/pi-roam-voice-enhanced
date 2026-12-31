import type { VoiceEngine, VoicePlace } from "./voice/engine.ts";

/** Stopped engines own their unfinished delivery until it settles. Bind them only to a mounted
 * composer of the same conversation; no released Held or component callback survives navigation. */
const detachedPlace: VoicePlace = {
	room: {
		address: async () => {
			throw new Error("conversation unavailable");
		},
	},
	chat: () => undefined,
	settings: () => ({ voice: "", speed: 1 }),
	onChange: () => {},
};

export class DeliveryOwners {
	private readonly changed: () => void;
	constructor(changed: () => void) {
		this.changed = changed;
	}
	private readonly entries = new Map<string, Set<{ engine: VoiceEngine; unsubscribe: () => void }>>();
	private readonly places = new Map<string, Map<object, VoicePlace>>();

	bind(key: string, owner: object, place: VoicePlace): void {
		const places = this.places.get(key) ?? new Map<object, VoicePlace>();
		places.set(owner, place);
		this.places.set(key, places);
		this.refresh(key);
	}

	unbind(key: string, owner: object): void {
		const places = this.places.get(key);
		places?.delete(owner);
		if (places?.size === 0) this.places.delete(key);
		this.refresh(key);
	}

	retain(key: string, engine: VoiceEngine): void {
		// Detach before inspecting idle: a cleanup continuation may enqueue after stop.
		engine.moveTo(detachedPlace);
		if (engine.deliveryIdle) return;
		const entries = this.entries.get(key) ?? new Set();
		const entry = { engine, unsubscribe: () => {} };
		entries.add(entry);
		this.entries.set(key, entries);
		entry.unsubscribe = engine.subscribeDelivery(() => {
			this.changed();
			if (!engine.deliveryIdle) return;
			entry.unsubscribe();
			entries.delete(entry);
			if (entries.size === 0) this.entries.delete(key);
			engine.moveTo(detachedPlace);
			this.refresh(key);
		});
		this.refresh(key);
	}

	pending(key: string): boolean {
		return (this.entries.get(key)?.size ?? 0) > 0;
	}

	failed(key: string): VoiceEngine[] {
		return [...(this.entries.get(key) ?? [])]
			.map(({ engine }) => engine)
			.filter((engine) => engine.deliveryFailure !== undefined);
	}

	paused(key: string): VoiceEngine[] {
		return [...(this.entries.get(key) ?? [])].map(({ engine }) => engine).filter((engine) => engine.deliveryPaused);
	}

	refresh(key: string): void {
		const place = this.places.get(key)?.values().next().value;
		let first = true;
		for (const { engine } of [...(this.entries.get(key) ?? [])]) {
			if (first && place) engine.moveTo({ ...place, onChange: this.changed });
			else engine.moveTo(detachedPlace);
			first = false;
		}
	}
}
