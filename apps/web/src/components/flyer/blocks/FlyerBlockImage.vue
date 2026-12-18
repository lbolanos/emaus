<template>
	<!-- A free picture (a saint, a portrait of Jesus). Size it with the block's
	     resize edge; with no image picked yet it draws nothing on the flyer. -->
	<img
		v-if="url"
		:src="url"
		alt=""
		class="block h-auto w-full rounded-[length:var(--fb-radius)] shadow-lg"
		draggable="false"
		data-flyer-block-image
	/>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { FlyerContent } from '@/composables/useFlyerContent';

const props = defineProps<{
	content: FlyerContent;
	imageKey: 'image1' | 'image2';
}>();

const url = computed(() => props.content.blockImages?.[props.imageKey] || '');
</script>
