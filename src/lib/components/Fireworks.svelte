<script lang="ts">
	/**
	 * Fireworks over the whole screen, for the pause between a car reaching
	 * 1000 miles and the scoreboard. Drawn on one canvas with no dependencies:
	 * rockets rise from the bottom edge and burst into sparks that fall and
	 * fade. New rockets stop `FADE_MS` before `duration` runs out, so the sky
	 * is empty again by the time the scoreboard opens.
	 *
	 * Draws nothing at all under `prefers-reduced-motion`.
	 */
	let { duration }: { duration: number } = $props();

	/** How long the last sparks take to burn out. */
	const FADE_MS = 1200;
	const COLORS = ['#cc1414', '#fcd34d', '#5b93ff', '#34d399', '#f472b6', '#ffffff'];
	const GRAVITY = 0.00018; // px per ms², in CSS pixels

	type Rocket = { x: number; y: number; vy: number; top: number; color: string };
	type Spark = {
		x: number;
		y: number;
		vx: number;
		vy: number;
		born: number;
		life: number;
		color: string;
	};

	let canvas: HTMLCanvasElement;

	$effect(() => {
		if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
		const ctx = canvas.getContext('2d');
		if (!ctx) return;

		let w = 0;
		let h = 0;
		function resize() {
			const dpr = window.devicePixelRatio || 1;
			w = window.innerWidth;
			h = window.innerHeight;
			canvas.width = Math.round(w * dpr);
			canvas.height = Math.round(h * dpr);
			ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
		}
		resize();
		window.addEventListener('resize', resize);

		const rockets: Rocket[] = [];
		const sparks: Spark[] = [];
		const pick = <T,>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)];
		const start = performance.now();
		let last = start;
		let nextLaunch = start;
		let frame = 0;

		function launch(now: number) {
			rockets.push({
				x: w * (0.15 + Math.random() * 0.7),
				y: h,
				vy: -(0.55 + Math.random() * 0.25) * Math.max(1, h / 800),
				top: h * (0.15 + Math.random() * 0.3),
				color: pick(COLORS)
			});
			nextLaunch = now + 250 + Math.random() * 350;
		}

		function burst(r: Rocket, now: number) {
			const n = 40 + Math.floor(Math.random() * 25);
			const speed = 0.12 + Math.random() * 0.1;
			const second = Math.random() < 0.4 ? pick(COLORS) : r.color;
			for (let i = 0; i < n; i++) {
				const a = (i / n) * Math.PI * 2 + Math.random() * 0.2;
				const v = speed * (0.6 + Math.random() * 0.4);
				sparks.push({
					x: r.x,
					y: r.y,
					vx: Math.cos(a) * v,
					vy: Math.sin(a) * v,
					born: now,
					life: 800 + Math.random() * 400,
					color: i % 2 ? second : r.color
				});
			}
		}

		function tick(now: number) {
			const dt = Math.min(now - last, 50); // a hidden tab must not leap
			last = now;
			if (now - start < duration - FADE_MS && now >= nextLaunch) launch(now);

			// Fade the previous frame rather than clearing it, which leaves trails.
			ctx!.globalCompositeOperation = 'destination-out';
			ctx!.fillStyle = 'rgba(0,0,0,0.25)';
			ctx!.fillRect(0, 0, w, h);
			ctx!.globalCompositeOperation = 'lighter';

			for (let i = rockets.length - 1; i >= 0; i--) {
				const r = rockets[i];
				r.y += r.vy * dt;
				ctx!.fillStyle = r.color;
				ctx!.fillRect(r.x - 1, r.y, 2, 6);
				if (r.y <= r.top) {
					burst(r, now);
					rockets.splice(i, 1);
				}
			}
			for (let i = sparks.length - 1; i >= 0; i--) {
				const p = sparks[i];
				const age = (now - p.born) / p.life;
				if (age >= 1) {
					sparks.splice(i, 1);
					continue;
				}
				p.vy += GRAVITY * dt;
				p.vx *= 0.985;
				p.vy *= 0.985;
				p.x += p.vx * dt;
				p.y += p.vy * dt;
				ctx!.globalAlpha = 1 - age;
				ctx!.fillStyle = p.color;
				ctx!.beginPath();
				ctx!.arc(p.x, p.y, 1.8, 0, Math.PI * 2);
				ctx!.fill();
			}
			ctx!.globalAlpha = 1;
			frame = requestAnimationFrame(tick);
		}
		frame = requestAnimationFrame(tick);

		return () => {
			cancelAnimationFrame(frame);
			window.removeEventListener('resize', resize);
		};
	});
</script>

<canvas
	bind:this={canvas}
	class="pointer-events-none fixed inset-0 z-40 h-full w-full"
	aria-hidden="true"
></canvas>
