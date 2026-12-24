<template>
  <svg class="tree-icon" :class="kind" aria-hidden="true" viewBox="0 0 20 20"
    fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
    <path v-if="kind === 'folder'" fill="currentColor" fill-opacity=".16"
      :d="open
        ? 'M2 15V5Q2 3 4 3H8L10 5H16Q18 5 18 7M2 16L5 8H19L16 16Z'
        : 'M2 14V5Q2 3 4 3H8L10 5H16Q18 5 18 7V14Q18 16 16 16H4Q2 16 2 14Z'" />
    <path v-else-if="kind === 'markdown'" d="M2 4H18V16H2ZM5 13V7L8 11L11 7V13M14.5 7V13M13 11.5L14.5 13L16 11.5" />
    <path v-else-if="kind === 'json'" d="M8 3Q5 3 5 6V8L3 10L5 12V14Q5 17 8 17M12 3Q15 3 15 6V8L17 10L15 12V14Q15 17 12 17" />
    <path v-else-if="kind === 'table'" d="M2 3H18V17H2ZM2 8H18M2 12.5H18M8 8V17" />
    <path v-else-if="kind === 'image'" d="M2 3H18V17H2ZM2 14L7 9L11 13L14 10L18 14M14 7a1 1 0 1 1-2 0a1 1 0 1 1 2 0" />
    <path v-else-if="kind === 'config'" d="M2 6H5M9 6H18M2 14H11M15 14H18M5 6a2 2 0 1 0 4 0a2 2 0 1 0-4 0M11 14a2 2 0 1 0 4 0a2 2 0 1 0-4 0" />
    <path v-else-if="kind === 'code'" d="M6 6L2 10L6 14M14 6L18 10L14 14M12 3L8 17" />
    <path v-else d="M4 2H12L16 6V18H4ZM11 2V7H16M7 10H13M7 13.5H11" />
  </svg>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { fileExtension, previewKindFromName } from '../electron/documentKind';
import type { FileTreeEntry } from '../electron/fileTreeModel';

const props = defineProps<{ entry: FileTreeEntry; open?: boolean }>();
const kind = computed(() => {
  const { name, kind } = props.entry;
  if (kind === 'dir') return 'folder';
  const preview = previewKindFromName(name);
  if (preview === 'markdown') return 'markdown';
  if (preview === 'svg' || preview === 'mermaid') return 'image';
  const ext = fileExtension(name);
  if (preview === 'json' || preview === 'jsonl' || /^(jsonc|json5)$/.test(ext)) return 'json';
  if (/^(csv|tsv)$/.test(ext)) return 'table';
  if (/^(yaml|yml|toml|ini|conf|config|cfg|env|properties)$/.test(ext) || name.startsWith('.')) return 'config';
  if (/^(c|cc|cpp|cs|h|hh|hpp|[cm]?js|jsx|tsx?|vue|svelte|go|py|java|kt|php|rb|rs|swift|dart|lua|sql|sh|bash|zsh|fish|html?|xml|s?css|sass|less)$/.test(ext)) return 'code';
  return 'text';
});
</script>

<style scoped>
.tree-icon {
  flex: none;
  width: 16px;
  height: 16px;
  color: var(--markly-textSecondary, #57606a);
}
.folder, .markdown { color: var(--markly-primary, #0969da); }
.json { color: color-mix(in srgb, #db8915 76%, var(--markly-text)); }
.table { color: color-mix(in srgb, #22a575 76%, var(--markly-text)); }
.code { color: color-mix(in srgb, #9967dc 76%, var(--markly-text)); }
.config { color: color-mix(in srgb, #178fa9 76%, var(--markly-text)); }
</style>
