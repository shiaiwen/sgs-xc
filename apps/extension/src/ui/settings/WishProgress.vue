<script setup lang="ts">
import { wishProgress } from '../../features/wish-pool.ts'
</script>
<template>
  <progress
    v-if="wishProgress != null"
    class="xc-wish"
    aria-label="心愿皮肤"
    :value="wishProgress"
    max="10000"
  />
</template>
<style scoped>
.xc-wish {
  display: block;
  width: calc(100% - 20px);
  height: 10px;
  margin: 6px 10px;
  accent-color: #bf883c;
}
</style>
