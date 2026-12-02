<script setup lang="ts">
import {computed, ref} from 'vue'
import {useI18n} from 'vue-i18n'
import BaseDialog from '@/shared/components/BaseDialog.vue'
import {type EnableMode, useSyncStore} from '@/core/sync/useSyncStore'

const sync = useSyncStore()
const {t} = useI18n()

const busy = ref(false)
const message = ref('')
const remoteCount = ref(0)
const choosing = ref(false)

const lastSync = computed(() =>
  sync.lastSyncAt ? new Date(sync.lastSyncAt).toLocaleString() : t('sync.never'),
)

async function run(task: () => Promise<void>) {
  busy.value = true
  message.value = ''
  try {
    await task()
  } catch (error) {
    message.value = error instanceof Error ? error.message : String(error)
  } finally {
    busy.value = false
  }
}

function onEnable() {
  void run(async () => {
    remoteCount.value = await sync.connect()
    if (remoteCount.value === 0) await sync.enable('merge')
    else choosing.value = true
  })
}

function choose(mode: EnableMode) {
  choosing.value = false
  void run(() => sync.enable(mode))
}

function cancelChoice() {
  // The dialog also emits `close` after a replace/merge choice: it must not sign out then.
  if (!choosing.value) return
  choosing.value = false
  void run(() => sync.cancelConnect())
}
</script>

<template>
  <section class="sync">
    <h3>{{ $t('sync.title') }}</h3>
    <p class="info">{{ $t('sync.description') }}</p>

    <p v-if="!sync.available" class="info">{{ $t('sync.notConfigured') }}</p>

    <template v-else-if="!sync.enabled">
      <p class="info">{{ $t('sync.storageInfo') }}</p>
      <div class="actions">
        <button type="button" class="btn" :disabled="busy" @click="onEnable">
          {{ $t('sync.enable') }}
        </button>
      </div>
    </template>

    <template v-else>
      <p class="info">{{ $t('sync.connectedAs', {email: sync.email ?? ''}) }}</p>
      <p class="info">
        <template v-if="sync.status === 'syncing'">{{ $t('sync.syncing') }}</template>
        <template v-else>{{ $t('sync.lastSync', {date: lastSync}) }}</template>
      </p>
      <p v-if="sync.status === 'reauth'" class="warning">{{ $t('sync.reauth') }}</p>
      <p v-if="sync.status === 'error' && sync.error" class="warning">{{ sync.error }}</p>
      <div class="actions">
        <button
          v-if="sync.status === 'reauth'"
          type="button"
          class="btn"
          :disabled="busy"
          @click="run(() => sync.reconnect())"
        >
          {{ $t('sync.reconnect') }}
        </button>
        <button
          v-else
          type="button"
          class="btn"
          :disabled="busy || sync.status === 'syncing'"
          @click="run(() => sync.syncNow())"
        >
          {{ $t('sync.syncNow') }}
        </button>
        <button type="button" class="btn" :disabled="busy" @click="run(() => sync.disable())">
          {{ $t('sync.disable') }}
        </button>
      </div>
    </template>

    <p v-if="message" class="warning">{{ message }}</p>

    <div v-if="sync.hasBackup" class="backup">
      <p class="info">{{ $t('sync.backupTitle') }}</p>
      <div class="actions">
        <button type="button" class="btn" :disabled="busy" @click="run(() => sync.restoreBackup())">
          {{ $t('sync.restore') }}
        </button>
        <button type="button" class="btn" :disabled="busy" @click="run(() => sync.dismissBackup())">
          {{ $t('sync.dismissBackup') }}
        </button>
      </div>
    </div>

    <BaseDialog :open="choosing" :title="$t('sync.existingTitle')" @close="cancelChoice">
      <div class="choice">
        <p class="warning">{{ $t('sync.existingWarning', {count: remoteCount}) }}</p>
        <p class="info">{{ $t('sync.existingBackup') }}</p>
        <div class="actions">
          <button type="button" class="btn danger" @click="choose('replace')">
            {{ $t('sync.replace') }}
          </button>
          <button type="button" class="btn" @click="choose('merge')">{{ $t('sync.merge') }}</button>
          <button type="button" class="btn" @click="cancelChoice">{{ $t('sync.cancel') }}</button>
        </div>
      </div>
    </BaseDialog>
  </section>
</template>

<style scoped>
.sync {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

h3 {
  margin: 0;
  font-size: 0.95rem;
}

p {
  margin: 0;
}

.info {
  font-size: 0.8rem;
  opacity: 0.75;
}

.warning {
  color: #e5484d;
  font-size: 0.85rem;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}

.choice {
  display: flex;
  flex-direction: column;
  gap: 0.8rem;
  max-width: 26rem;
}
</style>
