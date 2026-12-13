<script setup lang="ts">
import {onMounted, watch} from 'vue'
import {useConfigStore} from '@/core/stores/configStore'
import {useSyncStore} from '@/core/sync/useSyncStore'
import {pruneCache} from '@/core/storage/cacheCleanup'
import {i18n} from '@/shared/i18n'
import {useEngineFavicons} from '@/features/search/useEngineFavicons'
import SearchBar from '@/features/search/components/SearchBar.vue'
import EditToolbar from '@/features/layout/components/EditToolbar.vue'
import LayoutGrid from '@/features/layout/components/LayoutGrid.vue'
import AboutButton from '@/features/about/components/AboutButton.vue'
import WorkspaceSwitcher from '@/features/workspaces/components/WorkspaceSwitcher.vue'
import SettingsButton from '@/features/settings/components/SettingsButton.vue'

const store = useConfigStore()
const sync = useSyncStore()
useEngineFavicons()

onMounted(async () => {
  await store.load()
  await sync.init()
})

// Once per page load, after the config is known: drop caches no block refers to anymore.
const stopPruning = watch(
  () => store.loaded,
  (loaded) => {
    if (!loaded) return
    void pruneCache(store.config)
    stopPruning()
  },
)

watch(
  () => store.config.settings.locale,
  (locale) => {
    i18n.global.locale.value = locale
    document.documentElement.lang = locale
  },
  { immediate: true },
)

watch(
  () => store.config.settings.theme,
  (theme) => {
    if (theme === 'auto') delete document.documentElement.dataset.theme
    else document.documentElement.dataset.theme = theme
  },
  { immediate: true },
)
</script>

<template>
  <main v-if="store.loaded" class="app">
    <header class="top">
      <SearchBar />
    </header>
    <LayoutGrid />
    <EditToolbar />
    <WorkspaceSwitcher />
    <AboutButton />
    <SettingsButton />
  </main>
</template>

<style scoped>
.top {
  /* Reserve room for the fixed workspace/about/settings buttons so they never overlap the search bar */
  padding: 1.5rem 7.5rem 1.75rem;
}

/* Not enough room beside the search bar: the fixed buttons get their own row above it */
@media (max-width: 920px) {
  .top {
    padding: 4.25rem 1rem 1.5rem;
  }
}

.app {
  padding-bottom: 5rem;
}
</style>
