<script setup>
defineProps({
  dockedRight: Boolean,
})
</script>

<template>
  <svg
    viewBox="0 0 20 20"
    fill="none"
    stroke="currentColor"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <rect x="2" y="3" width="16" height="14" rx="2" />
    <path d="M13 3v14" />
    <path :d="dockedRight ? 'M9 7l-3 3 3 3' : 'M6 7l3 3-3 3'" />
  </svg>
</template>
