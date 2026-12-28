import adapter from '@sveltejs/adapter-auto';
import { sveltekit } from '@sveltejs/kit/vite';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';

export default defineConfig({
	// Navigateurs visés par Vite 7, gardés tels quels : par défaut, Vite 8 écrit les règles responsive
	// (`@media (width<=…)`) dans une syntaxe ignorée par les iPhone d'avant iOS 16.4.
	build: { target: ['chrome107', 'edge107', 'firefox104', 'safari16'] },
	plugins: [
		sveltekit({
			// Consult https://svelte.dev/docs/kit/integrations
			// for more information about preprocessors
			preprocess: vitePreprocess(),

			// Mode runes pour le code du projet : `pnpm check` et la compilation refusent l'ancienne syntaxe.
			compilerOptions: { runes: true },
			// Les dépendances gardent leur propre mode (une bibliothèque en ancienne syntaxe compile).
			dynamicCompileOptions: ({ filename }) =>
				filename.split(/[/\\]/).includes('node_modules') ? { runes: undefined } : undefined,

			// adapter-auto only supports some environments, see https://svelte.dev/docs/kit/adapter-auto for a list.
			// If your environment is not supported, or you settled on a specific environment, switch out the adapter.
			// See https://svelte.dev/docs/kit/adapters for more information about adapters.
			adapter: adapter(),
			// Nouvelle version déployée : détectée en une minute, la navigation suivante recharge la page
			// (src/routes/+layout.svelte) au lieu de garder l'ancien code dans un onglet resté ouvert.
			version: { pollInterval: 60_000 }
		})
	]
});
