<template>
  <aside
    ref="sidebarRef"
    class="bg-gray-800 text-white flex flex-col dark transition-all duration-300 ease-in-out focus:outline-none shadow-xl h-full"
    :class="isMobile ? 'w-64' : (isSidebarCollapsed ? 'w-20' : 'w-64')"
    tabindex="0"
    @keydown.up.prevent="navigateUp"
    @keydown.down.prevent="navigateDown"
    @keydown.enter.prevent="activateCurrentItem"
    @keydown.space.prevent="activateCurrentItem"
    @keydown.esc.prevent="handleEscape"
  >
    <!-- Logo + collapse button -->
    <div class="h-14 flex items-center justify-center relative px-3">
      <router-link to="/" class="flex items-center gap-2">
        <img src="/crossRoseButtT.png" alt="Emmaus Rose" class="w-8 h-8" />
        <span v-if="!isCollapsedView" class="text-xl font-light tracking-widest uppercase">{{ $t('landing.emmaus') }}</span>
      </router-link>
      <button
        v-if="!isMobile"
        @click="uiStore.toggleSidebar"
        class="absolute right-0 top-1/2 transform -translate-y-1/2 translate-x-1/2 bg-gray-700 hover:bg-gray-600 rounded-full p-1 z-10 transition-all duration-200 hover:scale-110 focus:outline-none focus:ring-2 focus:ring-blue-500"
        :title="isSidebarCollapsed ? 'Expandir sidebar' : 'Contraer sidebar'"
      >
        <ChevronLeft class="w-5 h-5 transition-transform duration-300" :class="{ 'rotate-180': isSidebarCollapsed }" />
      </button>
    </div>

    <!-- User dropdown -->
    <div class="px-3 py-2 border-t border-gray-700">
      <div v-if="auth.isAuthenticated && auth.user">
        <DropdownMenu>
          <DropdownMenuTrigger as-child>
            <button
              class="w-full flex items-center gap-3 px-2 py-1.5 rounded-md hover:bg-gray-700 transition-colors duration-200 focus:outline-none focus:ring-2 focus:ring-blue-500"
              :class="{ 'justify-center': isCollapsedView }"
            >
              <div class="w-8 h-8 rounded-full bg-gray-600 flex items-center justify-center shrink-0">
                <UserIcon class="w-4 h-4 text-gray-300" />
              </div>
              <div v-if="!isCollapsedView" class="flex-1 min-w-0 text-left">
                <div class="text-sm font-medium truncate">{{ auth.user.displayName }}</div>
                <template v-if="isRetreatSection">
                  <div v-if="currentRetreatRole" class="text-xs text-blue-400 truncate">
                    {{ roleDisplayName }}
                  </div>
                  <div v-else-if="retreatStore.selectedRetreatId" class="text-xs text-gray-500">
                    No role
                  </div>
                </template>
              </div>
              <ChevronDown v-if="!isCollapsedView" class="w-4 h-4 text-gray-400 shrink-0" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent :side="isCollapsedView ? 'right' : 'bottom'" :align="isCollapsedView ? 'start' : 'start'" class="w-56">
            <DropdownMenuLabel>
              <div>{{ auth.user.displayName }}</div>
              <div v-if="isRetreatSection && currentRetreatRole" class="text-xs font-normal text-muted-foreground">
                {{ roleDisplayName }}
              </div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <!-- Language sub-menu -->
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <Languages class="w-4 h-4 mr-2" />
                {{ $t('language.label') || 'Idioma' }}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <DropdownMenuItem @click="setLocale('en')">
                  {{ $t('language.english') }}
                  <span v-if="locale === 'en'" class="ml-auto text-blue-500">✓</span>
                </DropdownMenuItem>
                <DropdownMenuItem @click="setLocale('es')">
                  {{ $t('language.spanish') }}
                  <span v-if="locale === 'es'" class="ml-auto text-blue-500">✓</span>
                </DropdownMenuItem>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuItem @click="isHelpPanelOpen = true">
              <HelpCircle class="w-4 h-4 mr-2" />
              {{ $t('help.button.tooltip') }}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem @click="handleLogout" class="text-red-400 focus:text-red-400">
              <LogOut class="w-4 h-4 mr-2" />
              {{ $t('sidebar.logout') }}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <!-- Working without signal (specs/offline-mode, D11) -->
        <ConnectivityChip :collapsed="isCollapsedView" />
      </div>
    </div>

    <!-- Search: toggle button + input -->
    <div class="px-3 py-1.5 border-t border-gray-700">
      <div v-if="!isSearchOpen" class="flex justify-center">
        <TooltipProvider :delay-duration="100">
          <Tooltip>
            <TooltipTrigger as-child>
              <button
                @click="openSearch"
                class="flex items-center gap-2 px-2 py-1.5 text-gray-400 hover:text-white hover:bg-gray-700 rounded-md transition-all duration-200"
                :class="{ 'w-full justify-center': isCollapsedView }"
              >
                <Search class="w-4 h-4" />
                <span v-if="!isCollapsedView" class="text-sm">{{ $t('sidebar.searchPlaceholder') || 'Buscar...' }}</span>
              </button>
            </TooltipTrigger>
            <TooltipContent v-if="isCollapsedView" side="right">
              <p>{{ $t('sidebar.searchPlaceholder') || 'Buscar...' }}</p>
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </div>
      <div v-else>
        <div class="relative">
          <input
            ref="searchInput"
            id="sidebar-search"
            v-model="searchQuery"
            type="search"
            autocomplete="off"
            :aria-label="$t('sidebar.searchPlaceholder') || 'Search'"
            :placeholder="$t('sidebar.searchPlaceholder') || 'Buscar...'"
            class="w-full px-3 py-2 bg-gray-700 text-white rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 transition-all duration-200"
            @input="handleSearch"
            @keydown.down.prevent="handleSearchKeydown"
            @keydown.esc.prevent="closeSearch"
          />
          <button
            @click="closeSearch"
            class="absolute right-3 top-2.5 text-gray-400 hover:text-white transition-colors duration-200"
          >
            <X class="w-4 h-4" />
          </button>
        </div>
        <div v-if="searchQuery" class="mt-2 text-xs text-gray-400">
          {{ allMenuItems.length }} {{ allMenuItems.length === 1 ? $t('sidebar.searchResult') : $t('sidebar.searchResultPlural') }}
        </div>
      </div>
    </div>

    <nav class="flex flex-col flex-1 min-h-0">
      <!-- relative: the hidden native <select> that each reka-ui Select leaves (the retreat
           picker) is placed against this scroller and clipped by it. Without a positioned
           ancestor it is placed against <body> and stretches the page: double scrollbar on
           desktop whenever the picker sits below the fold (troubleshooting #39). -->
      <div class="relative flex-1 px-2 py-1 space-y-0 overflow-y-auto min-h-0">

        <!-- Favorites: pinned items, fixed at the top. Collapsible through
             its own uiStore flag (independent of the section accordion —
             see the store) and hidden while searching. The rows are plain
             copies with global-index -1 so DOM indices don't collide; the
             hover menu unpins straight from the copy. -->
        <div v-if="visibleFavoriteItems.length > 0" data-testid="sidebar-favorites">
          <div
            v-if="!isCollapsedView"
            class="px-2 py-1"
            @mouseenter="hoverSuggestions"
            @mouseleave="leaveSuggestions"
          >
            <Popover :open="suggestionsOpen" @update:open="suggestionsOpen = $event">
              <div class="flex items-center gap-1">
                <button
                  @click="uiStore.toggleFavoritesSection()"
                  class="flex-1 min-w-0 flex items-center justify-between text-xs font-bold text-amber-400 uppercase tracking-wider hover:text-amber-300 transition-all duration-200 hover:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-amber-500 rounded px-2 py-1 group"
                  :aria-expanded="!uiStore.favoritesCollapsed"
                  aria-controls="section-favorites"
                >
                  <span>{{ $t('sidebar.favorites') }}</span>
                  <ChevronDown
                    class="w-4 h-4 transition-all duration-200 text-amber-500 group-hover:text-amber-300"
                    :class="{ 'rotate-180': uiStore.favoritesCollapsed }"
                  />
                </button>
                <!-- Pin suggestions: hover opens it on desktop (header
                     mouseenter); the button keeps it reachable on touch and
                     keyboard, where hover doesn't exist. -->
                <PopoverTrigger v-if="suggestedItems.length" as-child>
                  <!-- ::before expands the tap target to 40px (same standard
                       as the star) without growing the compact header. -->
                  <button
                    type="button"
                    data-testid="favorite-suggestions-trigger"
                    class="relative z-10 p-1.5 rounded-md text-gray-400 hover:text-amber-400 hover:bg-gray-700 transition-colors duration-200 flex items-center justify-center before:absolute before:-inset-[6px] before:content-['']"
                    :aria-label="$t('sidebar.suggestedFavorites')"
                  >
                    <Plus class="w-4 h-4" />
                  </button>
                </PopoverTrigger>
              </div>
              <PopoverContent
                side="right"
                align="start"
                class="w-60 p-1"
                data-testid="favorite-suggestions"
                @mouseenter="cancelSuggestionsClose"
                @mouseleave="leaveSuggestions"
              >
                <p class="px-2 py-1 text-xs font-semibold text-gray-400 uppercase tracking-wider">
                  {{ $t('sidebar.suggestedFavorites') }}
                </p>
                <button
                  v-for="item in suggestedItems"
                  :key="`suggestion-${item.name}`"
                  type="button"
                  class="w-full flex items-center px-2 py-2 text-sm font-medium text-gray-300 hover:bg-gray-700 hover:text-white rounded-md transition-colors duration-200"
                  :aria-label="$t('sidebar.pinSuggestion', { name: $t(item.label) })"
                  @click="menuFavoritesStore.toggleFavorite(item.routeName)"
                >
                  <component
                    :is="item.icon"
                    class="w-4 h-4 flex-shrink-0 mr-3 text-gray-400 group-hover:text-gray-200"
                  />
                  <span class="truncate">{{ $t(item.label) }}</span>
                  <span
                    v-if="item.views > 0"
                    class="ml-auto shrink-0 pl-2 text-xs font-normal text-gray-500"
                  >{{ item.views === 1 ? $t('sidebar.viewCountOne') : $t('sidebar.viewCountMany', { count: item.views }) }}</span>
                </button>
              </PopoverContent>
            </Popover>
          </div>
          <!-- max-h sized for the API cap (12 items ≈ 528px), unlike
               SidebarSection's max-h-96 which would clip the last rows. -->
          <div
            :id="isCollapsedView ? undefined : 'section-favorites'"
            class="overflow-hidden transition-all duration-300 ease-in-out"
            :class="isCollapsedView || !uiStore.favoritesCollapsed ? 'max-h-[34rem] opacity-100' : 'max-h-0 opacity-0'"
          >
            <!-- One-time discovery hint for the dwell menu; dismissing it (or
                 the first pin) persists in localStorage via the store. -->
            <div
              v-if="!isCollapsedView && !menuFavoritesStore.hintDismissed"
              data-testid="favorites-hint"
              class="flex items-start gap-1 px-3 pb-1 text-[11px] leading-snug text-gray-400"
            >
              <span class="flex-1">{{ $t('sidebar.favoritesHint') }}</span>
              <button
                type="button"
                class="-mt-0.5 shrink-0 rounded p-1 text-gray-500 hover:bg-gray-700 hover:text-gray-200"
                :aria-label="$t('sidebar.dismissHint')"
                @click="menuFavoritesStore.dismissHint()"
              >
                <X class="w-3 h-3" />
              </button>
            </div>
            <div class="space-y-1">
              <SidebarMenuItem
                v-for="item in visibleFavoriteItems"
                :key="`favorite-${item.name}`"
                :item="item"
                :is-collapsed-view="isCollapsedView"
                :is-focused="isItemFocused(item)"
                :global-index="-1"
                :route-with-params="getRouteWithParams(item)"
                :badge="itemBadge(item.name)" :badge-color="itemBadgeColor(item.name)"
                :is-favorite="menuFavoritesStore.isFavorite(item.routeName)"
                @toggle-favorite="menuFavoritesStore.toggleFavorite(item.routeName)"
                @mouseenter="setFocusedIndex(item, 'mouse')"
                @mouseleave="clearMouseFocus"
                @focus="setFocusedIndex(item)"
              />
            </div>
          </div>
        </div>

        <!-- Non-retreat top sections (community, social) -->
        <!-- Community context section: replaces the flat one while browsing
             communities/:id/* (hidden during search). -->
        <CommunityContextSection
          v-if="hideFlatCommunitySection"
          :community-id="String(route.params.id)"
          :is-collapsed-view="isCollapsedView"
        />
        <template v-for="section in topNonRetreatSections" :key="section.category">
          <SidebarSection
            :section="section"
            :is-collapsed-view="isCollapsedView"
            :is-section-collapsed="isSectionCollapsed(section.category)"
            @toggle="toggleSection(section.category)"
          >
            <template v-for="item in section.items" :key="item.name">
              <SidebarMenuItem
                :item="item"
                :is-collapsed-view="isCollapsedView"
                :is-focused="isItemFocused(item)"
                :global-index="getGlobalItemIndex(item)"
                :route-with-params="getRouteWithParams(item)"
                :badge="itemBadge(item.name)" :badge-color="itemBadgeColor(item.name)"
                :is-favorite="menuFavoritesStore.isFavorite(item.routeName)"
                @toggle-favorite="menuFavoritesStore.toggleFavorite(item.routeName)"
                @mouseenter="setFocusedIndex(item, 'mouse')"
                @mouseleave="clearMouseFocus"
                @focus="setFocusedIndex(item)"
              />
            </template>
          </SidebarSection>
        </template>

        <!-- ===== RETIRO PARENT GROUP ===== -->
        <div v-if="(topRetreatSections.length > 0 || !isCollapsedView) && (!searchQuery.trim() || topRetreatSections.length > 0)" class="mt-1">
          <!-- Retiro parent header -->
          <div class="px-2 py-2">
            <TooltipProvider :delay-duration="100">
              <Tooltip>
                <TooltipTrigger as-child>
                  <button
                    @click="toggleRetreatGroup"
                    class="w-full flex items-center justify-between text-xs font-bold text-amber-400 uppercase tracking-wider hover:text-amber-300 transition-all duration-200 hover:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-amber-500 rounded px-2 py-1.5 group"
                    :class="{ 'justify-center': isCollapsedView }"
                    :aria-expanded="!isRetreatGroupCollapsed"
                  >
                    <div class="flex items-center gap-2">
                      <Cross class="w-4 h-4" />
                      <span v-if="!isCollapsedView">{{ $t('sidebar.sections.retreat') || 'Retiro' }}</span>
                    </div>
                    <ChevronDown
                      v-if="!isCollapsedView"
                      class="w-4 h-4 transition-all duration-200 text-amber-500 group-hover:text-amber-300"
                      :class="{ 'rotate-180': isRetreatGroupCollapsed }"
                    />
                  </button>
                </TooltipTrigger>
                <TooltipContent v-if="isCollapsedView" side="right">
                  <p>{{ $t('sidebar.sections.retreat') || 'Retiro' }}</p>
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          </div>

          <!-- Retiro group content (retreat selector + all retreat sections) -->
          <div
            class="overflow-hidden transition-all duration-300 ease-in-out"
            :class="{
              'max-h-0 opacity-0': isRetreatGroupCollapsed && !searchQuery.trim(),
              'max-h-[2000px] opacity-100': !isRetreatGroupCollapsed || searchQuery.trim()
            }"
          >
            <!-- Retreat Selector (inside retreat parent) -->
            <div v-if="!isCollapsedView" class="px-3 py-2 mx-2 mb-2 bg-gray-750 rounded-md border border-gray-700">
              <div v-if="retreatStore.loading" class="text-sm text-gray-400">{{ $t('sidebar.loadingRetreats') }}</div>
              <div v-else-if="retreatStore.retreats.length === 0" class="text-center">
                <p class="text-sm text-gray-400 mb-2">{{ $t('sidebar.noRetreatsFound') }}</p>
                <Button v-if="can.create('retreat')" @click="isAddModalOpen = true" class="w-full" size="sm">
                  <Plus class="w-4 h-4 mr-2" />
                  {{ $t('sidebar.addRetreat') }}
                </Button>
              </div>
              <div v-else class="space-y-2">
                <Select v-model="retreatStore.selectedRetreatId as string">
                  <TooltipProvider :delay-duration="150">
                    <Tooltip>
                      <TooltipTrigger as-child>
                        <SelectTrigger
                          id="retreat-selector"
                          class="bg-gray-700 border-gray-600 text-white text-sm min-w-0 [&>span]:line-clamp-1 [&>span]:text-left"
                        >
                          <SelectValue :placeholder="$t('sidebar.selectRetreat')" />
                        </SelectTrigger>
                      </TooltipTrigger>
                      <TooltipContent v-if="selectedRetreatLabel" side="right" class="max-w-xs break-words">
                        {{ selectedRetreatLabel }}
                      </TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem v-for="retreat in retreatStore.retreats" :key="retreat.id" :value="retreat.id">
                        <span class="block truncate">{{ retreat.parish }} - {{ formatDate(retreat.startDate) }}</span>
                      </SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
                <div class="flex items-center gap-1.5">
                  <TooltipProvider :delay-duration="150">
                    <Tooltip v-if="can.create('retreat')">
                      <TooltipTrigger as-child>
                        <Button @click="isAddModalOpen = true" variant="outline" size="icon" :aria-label="$t('sidebar.addRetreat')" class="h-7 w-7 border-gray-600 text-gray-300 hover:text-white hover:bg-gray-700">
                          <Plus class="w-3.5 h-3.5" />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>{{ $t('sidebar.addRetreat') }}</TooltipContent>
                    </Tooltip>
                    <Tooltip v-if="retreatStore.selectedRetreatId && can.update('retreat')">
                      <TooltipTrigger as-child>
                        <Button @click="isEditModalOpen = true" variant="outline" size="icon" :aria-label="$t('common.edit')" class="h-7 w-7 border-gray-600 text-gray-300 hover:text-white hover:bg-gray-700">
                          <EditIcon class="w-3.5 h-3.5" />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>{{ $t('common.edit') }}</TooltipContent>
                    </Tooltip>
                    <Tooltip v-if="retreatStore.selectedRetreatId && canDeleteSelectedRetreat">
                      <TooltipTrigger as-child>
                        <Button @click="isDeleteRetreatOpen = true" variant="outline" size="icon" :aria-label="$t('common.delete')" class="h-7 w-7 border-gray-600 text-gray-300 hover:text-white hover:bg-red-900/40 hover:border-red-700">
                          <Trash2 class="w-3.5 h-3.5" />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>{{ $t('common.delete') }}</TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                  <!-- Fecha de inicio del retiro seleccionado (junto a los botones) -->
                  <span
                    v-if="selectedRetreatStartDate"
                    class="ml-auto flex items-center gap-1 text-xs text-gray-400 whitespace-nowrap"
                  >
                    <Clock class="w-3 h-3 flex-shrink-0" />
                    {{ selectedRetreatStartDate }}
                  </span>
                </div>
                <!-- Permission refresh indicator -->
                <div v-if="authStore.refreshingProfile" class="flex items-center text-xs text-blue-400">
                  <svg class="animate-spin mr-2 h-3 w-3 text-blue-400" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                    <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
                    <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                  </svg>
                  Updating permissions...
                </div>
              </div>
            </div>

            <!-- Retreat sub-sections -->
            <div class="pl-1">
              <template v-for="section in topRetreatSections" :key="section.category">
                <SidebarSection
                  :section="section"
                  :is-collapsed-view="isCollapsedView"
                  :is-section-collapsed="isSectionCollapsed(section.category)"
                  @toggle="toggleSection(section.category)"
                >
                  <template v-for="item in section.items" :key="item.name">
                    <SidebarMenuItem
                      :item="item"
                      :is-collapsed-view="isCollapsedView"
                      :is-focused="isItemFocused(item)"
                      :global-index="getGlobalItemIndex(item)"
                      :route-with-params="getRouteWithParams(item)"
                      :badge="itemBadge(item.name)" :badge-color="itemBadgeColor(item.name)"
                      :is-favorite="menuFavoritesStore.isFavorite(item.routeName)"
                      @toggle-favorite="menuFavoritesStore.toggleFavorite(item.routeName)"
                      @mouseenter="setFocusedIndex(item, 'mouse')"
                      @mouseleave="clearMouseFocus"
                      @focus="setFocusedIndex(item)"
                    />
                  </template>
                </SidebarSection>
              </template>
            </div>
          </div>
        </div>
      </div>

      <!-- Bottom Sections -->
      <div class="px-2 py-4 border-t border-gray-700">
        <template v-for="section in filteredMenuSections.filter(s => s.position === 'bottom')" :key="section.category">
          <SidebarSection
            :section="section"
            :is-collapsed-view="isCollapsedView"
            :is-section-collapsed="isSectionCollapsed(section.category)"
            @toggle="toggleSection(section.category)"
          >
            <template v-for="item in section.items" :key="item.name">
              <SidebarMenuItem
                :item="item"
                :is-collapsed-view="isCollapsedView"
                :is-focused="isItemFocused(item)"
                :global-index="getGlobalItemIndex(item)"
                :route-with-params="getRouteWithParams(item)"
                :badge="itemBadge(item.name)" :badge-color="itemBadgeColor(item.name)"
                :is-favorite="menuFavoritesStore.isFavorite(item.routeName)"
                @toggle-favorite="menuFavoritesStore.toggleFavorite(item.routeName)"
                @mouseenter="setFocusedIndex(item, 'mouse')"
                @mouseleave="clearMouseFocus"
                @focus="setFocusedIndex(item)"
              />
            </template>
          </SidebarSection>
        </template>
      </div>
    </nav>
  </aside>

  <!-- Modals & Panels (teleported) -->
  <RetreatModal
    :open="isAddModalOpen"
    mode="add"
    @update:open="isAddModalOpen = $event"
  />
  <RetreatModal
    :open="isEditModalOpen"
    mode="edit"
    :retreat="retreatStore.selectedRetreat"
    @update:open="isEditModalOpen = $event"
    @update="handleEditRetreat"
  />
  <DeleteRetreatDialog
    v-model:open="isDeleteRetreatOpen"
    :retreat="retreatStore.selectedRetreat"
  />
  <HelpPanel :open="isHelpPanelOpen" @close="isHelpPanelOpen = false" />
</template>

<script setup lang="ts">
import { storeToRefs } from 'pinia';
import { ref, computed, nextTick, onMounted, onBeforeUnmount, onUnmounted, watch } from 'vue';
import { LogOut, Users, UtensilsCrossed, LayoutDashboard, ChevronLeft, Home, Ban, Bed, HandHeart, DollarSign, NotebookPen, Building, UsersRound, Salad, FileX, UserCheck, ShoppingBag, Pill, Shirt, UserCog, Table, Settings, Package, Globe, Briefcase, Search, X, ArrowRight, ChevronDown, Lock, CreditCard, Activity, KeyRound, Heart, UserPlus, UserCircle, MessageSquare, MessageCircle, Clock, ClipboardList, BookOpen, Plus, Edit as EditIcon, HelpCircle, Cross, User as UserIcon, Languages, DoorOpen, Trash2, Flag, Mail, Bot } from 'lucide-vue-next';
import { useAuthStore } from '@/stores/authStore';
import { useReceptionStore } from '@/stores/receptionStore';
import { useWaInboxStore } from '@/stores/waInboxStore';
import { useLetterStore } from '@/stores/letterStore';
import { useReceiptClaimsStore } from '@/stores/receiptClaimsStore';
import { useRouter, useRoute } from 'vue-router';
import { Button } from '@repo/ui';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@repo/ui';
import { useRetreatStore } from '@/stores/retreatStore';
import { useParticipantStore } from '@/stores/participantStore';
import { useUIStore } from '@/stores/ui';
import { useMenuFavoritesStore } from '@/stores/menuFavoritesStore';
import { useAuthPermissions } from '@/composables/useAuthPermissions';
import { useCommunityStore } from '@/stores/communityStore';
import { useRouteContext } from '@/composables/useRouteContext';
import { formatDate } from '@repo/utils';
import type { Retreat } from '@repo/types';
import RetreatModal from '@/components/RetreatModal.vue';
import DeleteRetreatDialog from '@/components/DeleteRetreatDialog.vue';
import HelpPanel from '@/components/HelpPanel.vue';
import SidebarSection from '@/components/layout/SidebarSection.vue';
import { useI18n } from 'vue-i18n';
import { storeLocale } from '@/i18n';
import SidebarMenuItem from '@/components/layout/SidebarMenuItem.vue';
import CommunityContextSection from '@/components/layout/CommunityContextSection.vue';
import ConnectivityChip from '@/components/offline/ConnectivityChip.vue';
import { pendingOps } from '@/offline/outbox';

type PermissionType = 'retreat' | 'participant' | 'table' | 'house' | 'user' | 'retreatInventory' | 'inventoryItem' | 'payment' | 'responsability' | 'messageTemplate' | 'santisimo' | 'schedule' | 'scheduleTemplate' | 'preRetreatTask' | 'preRetreatTaskTemplate' | 'retreatPreparation' | 'whatsappInbox' | 'letter' | 'superadmin';

export interface MenuItem {
  name: string;
  routeName: string;
  icon: any;
  permission?: PermissionType;
  // Operación a exigir sobre `permission` (default 'read'). Usado por
  // Medicinas/Alimentos para pedir 'health' en vez del 'read' general, que
  // hoy tiene hasta regular_server.
  permissionOperation?: 'read' | 'health';
  requiresRetreat?: boolean;
  label: string;
  category?: string;
  href?: string;
  onClick?: () => void;
}

export interface MenuSection {
  category: string;
  items: MenuItem[];
  isCollapsed?: boolean;
  position: 'top' | 'bottom';
}

const RETREAT_CATEGORIES = ['main', 'people', 'assignments', 'logistics', 'communications', 'reports', 'services', 'administration'];

const auth = useAuthStore();
const authStore = useAuthStore();
const router = useRouter();
const retreatStore = useRetreatStore();
const communityStore = useCommunityStore();
const uiStore = useUIStore();
const receptionStore = useReceptionStore();
const letterStore = useLetterStore();
const participantStore = useParticipantStore();
const waInboxStore = useWaInboxStore();
const menuFavoritesStore = useMenuFavoritesStore();
const { participants } = storeToRefs(participantStore);
const { isSidebarCollapsed, isMobile, collapsedSections, isRetreatGroupCollapsed } = storeToRefs(uiStore);
const { can, isSuperadmin, currentRetreatRole, canAccessResource, canManageRetreatById, userPermissions } =
  useAuthPermissions();
const route = useRoute();
const { isRetreatSection, currentSectionTitle } = useRouteContext();
const { locale, t } = useI18n();

const participantCounts = computed(() => {
  const ps = participants.value || [];
  return {
    walkers:   ps.filter(p => p.type === 'walker'         && !p.isCancelled).length,
    servers:   ps.filter(p => p.type === 'server'         && !p.isCancelled).length,
    angelitos: ps.filter(p => p.type === 'partial_server' && !p.isCancelled).length,
    waiting:   ps.filter(p => p.type === 'waiting'        && !p.isCancelled).length,
    canceled:  ps.filter(p => p.isCancelled).length,
    // The API only sends specialCase to participant:health, the same set that
    // sees the item: for everyone else this stays 0 (no badge).
    specialCases: ps.filter(p => p.type === 'walker' && !p.isCancelled && p.specialCase === true).length,
  };
});

const ITEM_BADGE: Record<string, { color: string; count: () => number | null }> = {
  walkers:      { color: 'bg-blue-500',   count: () => participantCounts.value.walkers   || null },
  servers:      { color: 'bg-green-600',  count: () => participantCounts.value.servers   || null },
  angelitos:    { color: 'bg-purple-500', count: () => participantCounts.value.angelitos || null },
  'waiting-list': { color: 'bg-amber-500', count: () => participantCounts.value.waiting  || null },
  canceled:     { color: 'bg-red-500',    count: () => participantCounts.value.canceled  || null },
  reception:    { color: 'bg-amber-500',  count: () => receptionStore.pendingCount       || null },
  'special-cases': { color: 'bg-amber-500', count: () => participantCounts.value.specialCases || null },
  // WhatsApp inbox (specs/whatsapp-inbox v1.1): the user's unread. The store
  // refreshes on retreat change and through the view's socket; the poll below
  // covers the closed view.
  'wa-inbox': { color: 'bg-emerald-500', count: () => waInboxStore.totalUnread || null },
  // Cartas de familias: pendientes de revisión (specs/letters-email).
  letters:      { color: 'bg-purple-600', count: () => letterStore.pendingCount          || null },
  // Comprobantes de pago enviados por las familias, pendientes de aplicar.
  payments:     { color: 'bg-emerald-600', count: () => receiptClaimsStore.pendingCount  || null },
};

// Comprobantes pendientes (badge de «Pagos»): store compartido con la bandeja
// de comprobantes, que lo baja al aplicar/descartar. Sin payment:read → null.
const receiptClaimsStore = useReceiptClaimsStore();

function itemBadge(name: string): number | null {
  return ITEM_BADGE[name]?.count() ?? null;
}
function itemBadgeColor(name: string): string {
  return ITEM_BADGE[name]?.color ?? 'bg-gray-500';
}

// WhatsApp inbox badge (v1.1): refresh on retreat change and every 60 s — the
// open view also refreshes instantly over the socket. The API answers 403
// without the permission and the store swallows it (the badge stays as is).
const refreshWaBadge = () => {
  const id = retreatStore.selectedRetreatId;
  if (id) void waInboxStore.refreshBadge(id);
};
watch(() => retreatStore.selectedRetreatId, refreshWaBadge, { immediate: true });
const waBadgeTimer = setInterval(refreshWaBadge, 60_000);
onUnmounted(() => clearInterval(waBadgeTimer));

const ROLE_DISPLAY_NAMES: Record<string, string> = {
  superadmin: 'Super Administrador',
  region_admin: 'Admin Regional',
  regular: 'Usuario',
  admin: 'Administrador',
  treasurer: 'Tesorero',
  logistics: 'Logística',
  communications: 'Comunicaciones',
  regular_server: 'Servidor',
};
const roleDisplayName = computed(() => {
  if (!currentRetreatRole.value) return '';
  return ROLE_DISPLAY_NAMES[currentRetreatRole.value.name] || currentRetreatRole.value.name;
});

const setLocale = (lang: string) => {
  locale.value = lang;
  storeLocale(lang);
};

// Computed: in mobile we never show collapsed view (always expanded in drawer)
const isCollapsedView = computed(() => !isMobile.value && isSidebarCollapsed.value);

const sidebarRef = ref<HTMLElement>();
const searchInput = ref<HTMLInputElement>();
const searchQuery = ref('');
const focusedIndex = ref(-1);
// 'mouse' hover only syncs focusedIndex so arrow-key navigation can continue
// from the hovered item; the focus ring is exclusive to keyboard navigation
// (hover already has its own hover: styles and must not look like the active item).
const focusSource = ref<'mouse' | 'keyboard' | null>(null);
const isSearchFocused = ref(false);
const isSearchOpen = ref(false);
const expandedWhenCollapsed = ref<string | null>(null);

// Retreat parent group state lives in useUIStore (shared with the mobile
// drawer instance of this sidebar); this thin wrapper keeps the template call.
const toggleRetreatGroup = () => uiStore.toggleRetreatGroup();

// Header-absorbed state
const isAddModalOpen = ref(false);
const isEditModalOpen = ref(false);
const isDeleteRetreatOpen = ref(false);
const isHelpPanelOpen = ref(false);

// Etiqueta completa del retiro seleccionado (para el tooltip al hover).
const selectedRetreatLabel = computed(() => {
	const r = retreatStore.selectedRetreat;
	return r ? `${r.parish} - ${formatDate(r.startDate)}` : '';
});

// Fecha de inicio del retiro seleccionado (se muestra junto a los botones; la píldora
// trunca el nombre largo y puede ocultar la fecha).
const selectedRetreatStartDate = computed(() => {
	const r = retreatStore.selectedRetreat;
	return r?.startDate ? formatDate(r.startDate) : '';
});

// Puede borrar el retiro seleccionado: superadmin siempre; admin solo si lo creó.
// El backend valida la matriz real (403/409); esto controla la visibilidad.
const canDeleteSelectedRetreat = computed(() => {
	const r = retreatStore.selectedRetreat;
	if (!r) return false;
	if (isSuperadmin.value) return true;
	return can.delete('retreat') && r.createdBy === authStore.user?.id;
});

// Same rule as GET /domain-audit/retreat/:id (domainAuditController): global
// audit:read, the retreat's creator, or an admin of the retreat. Without it the
// item showed for anyone with a retreat selected and the API answered 403.
const canReadDomainAudit = computed(() => {
  const retreatId = retreatStore.selectedRetreatId;
  if (!retreatId) return false;
  if (auth.userProfile?.roles?.some(role => role.role.name === 'superadmin')) return true;
  if (userPermissions.value.includes('audit:read')) return true;
  const userId = authStore.user?.id;
  if (userId && retreatStore.selectedRetreat?.createdBy === userId) return true;
  return canManageRetreatById(retreatId);
});

// Auto-close mobile menu on navigation
watch(() => route.fullPath, () => {
  if (isMobile.value) uiStore.closeMobileMenu();
});

// Watch retreat selection to refresh permissions and reception stats
watch(
  () => retreatStore.selectedRetreatId,
  async (newId, oldId) => {
    if (newId && newId !== oldId) {
      await authStore.refreshUserProfile();
      // If we're on a retreat-scoped route, swap the :id param so the view
      // reloads for the newly selected retreat instead of showing stale data.
      if (route.meta?.requiresRetreat && route.params.id && route.params.id !== newId) {
        router.replace({
          name: route.name as string,
          params: { ...route.params, id: newId },
          query: route.query,
        }).catch(() => {});
      }
    }
    if (newId) {
      // Load participants so sidebar badges populate immediately on retreat switch
      participantStore.filters.retreatId = newId;
      participantStore.fetchParticipants().catch(() => {});

      // Load reception pending count
      try {
        const { getReceptionStats } = await import('@/services/api');
        const stats = await getReceptionStats(newId);
        receptionStore.setPending(stats.pending);
      } catch {
        // non-critical
      }

      // Cartas de familias: badge de pendientes + realtime (solo si el usuario
      // puede leer cartas — el subscribe valida permiso en el server).
      try {
        const { useLetterStore } = await import('@/stores/letterStore');
        const letters = useLetterStore();
        await letters.fetchCounts(newId);
        letters.subscribeRealtime(newId);
      } catch {
        // non-critical
      }

      // Comprobantes de pago pendientes de aplicar (badge de «Pagos»).
      void receiptClaimsStore.refreshPending(newId);
    }
  },
  { immediate: true },
);

const menuSections: MenuSection[] = [
  {
    category: 'community',
    items: [
      {
        name: 'my-communities',
        routeName: 'my-communities',
        icon: UsersRound,
        requiresRetreat: false,
        label: 'sidebar.myCommunities'
      },
      {
        name: 'communities',
        routeName: 'communities',
        icon: UsersRound,
        requiresRetreat: false,
        label: 'sidebar.communities'
      },
      {
        name: 'pending-communities',
        routeName: 'pending-communities',
        icon: UsersRound,
        requiresRetreat: false,
        permission: 'superadmin',
        label: 'sidebar.pendingCommunities'
      }
    ],
    position: 'top'
  },
  {
    category: 'social',
    items: [
      {
        name: 'my-profile',
        routeName: 'profile',
        icon: UserCircle,
        requiresRetreat: false,
        label: 'sidebar.myProfile'
      },
      {
        name: 'search-users',
        routeName: 'search-users',
        icon: Search,
        requiresRetreat: false,
        label: 'sidebar.searchUsers'
      },
      {
        name: 'friends',
        routeName: 'friends',
        icon: Heart,
        requiresRetreat: false,
        label: 'sidebar.friends'
      },
      {
        name: 'followers',
        routeName: 'followers',
        icon: UserPlus,
        requiresRetreat: false,
        label: 'sidebar.followers'
      },
      {
        name: 'testimonials',
        routeName: 'testimonials',
        icon: MessageSquare,
        requiresRetreat: false,
        label: 'sidebar.testimonials'
      },
      {
        name: 'my-retreats',
        routeName: 'my-retreats',
        icon: Clock,
        requiresRetreat: false,
        label: 'sidebar.myRetreats'
      }
    ],
    position: 'top'
  },
  {
    category: 'main',
    items: [
      {
        name: 'dashboard',
        routeName: 'retreat-dashboard',
        icon: LayoutDashboard,
        requiresRetreat: true,
        label: 'sidebar.retreatDashboard'
      }
    ],
    position: 'top'
  },
  {
    category: 'people',
    items: [
      {
        name: 'walkers',
        routeName: 'walkers',
        icon: Users,
        permission: 'participant',
        requiresRetreat: true,
        label: 'sidebar.walkers'
      },
      {
        name: 'servers',
        routeName: 'servers',
        icon: UtensilsCrossed,
        permission: 'participant',
        requiresRetreat: true,
        label: 'sidebar.servers'
      },
      {
        name: 'angelitos',
        routeName: 'angelitos',
        icon: Users,
        permission: 'participant',
        requiresRetreat: true,
        label: 'sidebar.partialServers'
      },
      {
        name: 'waiting-list',
        routeName: 'waiting-list',
        icon: UserCheck,
        requiresRetreat: true,
        label: 'sidebar.waitingList'
      },
      {
        name: 'canceled',
        routeName: 'canceled',
        icon: Ban,
        requiresRetreat: true,
        label: 'sidebar.canceled'
      },
      {
        name: 'reception',
        routeName: 'reception',
        icon: DoorOpen,
        permission: 'participant',
        requiresRetreat: true,
        label: 'sidebar.reception'
      }
    ],
    position: 'top'
  },
  {
    category: 'assignments',
    items: [
      {
        name: 'tables',
        routeName: 'tables',
        icon: Table,
        permission: 'table',
        requiresRetreat: true,
        label: 'sidebar.tables'
      },
      {
        name: 'responsibilities',
        routeName: 'responsibilities',
        icon: Briefcase,
        permission: 'responsability',
        requiresRetreat: true,
        label: 'sidebar.responsibilities'
      },
      {
        name: 'service-teams',
        routeName: 'service-teams',
        icon: UsersRound,
        permission: 'responsability',
        requiresRetreat: true,
        label: 'sidebar.serviceTeams'
      },
      {
        name: 'user-type-table',
        routeName: 'user-type-and-table',
        icon: UsersRound,
        permission: 'table',
        requiresRetreat: true,
        label: 'sidebar.userTypeAndTable'
      },
      {
        name: 'bed-assignments',
        routeName: 'bed-assignments',
        icon: Bed,
        permission: 'house',
        requiresRetreat: true,
        label: 'sidebar.bedAssignments'
      }
    ],
    position: 'top'
  },
  {
    category: 'logistics',
    items: [
      {
        name: 'santisimo',
        routeName: 'santisimo',
        icon: Cross,
        permission: 'santisimo',
        requiresRetreat: true,
        label: 'sidebar.santisimo'
      },
      {
        name: 'minuto-a-minuto',
        routeName: 'minuto-a-minuto',
        icon: Clock,
        permission: 'schedule',
        requiresRetreat: true,
        label: 'sidebar.minuteByMinute'
      },
      {
        name: 'server-briefing',
        routeName: 'server-briefing',
        icon: Clock,
        permission: 'schedule',
        requiresRetreat: true,
        label: 'sidebar.serverBriefing'
      },
      {
        name: 'pre-retreat-tasks',
        routeName: 'pre-retreat-tasks',
        icon: ClipboardList,
        permission: 'preRetreatTask',
        requiresRetreat: true,
        label: 'sidebar.preRetreatTasks'
      },
      {
        name: 'retreat-preparations',
        routeName: 'retreat-preparations',
        icon: BookOpen,
        permission: 'retreatPreparation',
        requiresRetreat: true,
        label: 'sidebar.retreatPreparations'
      },
      {
        name: 'my-schedule',
        routeName: 'my-schedule',
        icon: Clock,
        permission: 'schedule',
        requiresRetreat: true,
        label: 'sidebar.mySchedule'
      },
      {
        name: 'my-briefing',
        routeName: 'my-briefing',
        icon: Clock,
        permission: 'schedule',
        requiresRetreat: true,
        label: 'sidebar.myBriefing'
      },
      {
        name: 'inventory',
        routeName: 'inventory',
        icon: Package,
        permission: 'retreatInventory',
        requiresRetreat: true,
        label: 'sidebar.inventory'
      },
      {
        name: 'payments',
        routeName: 'payments',
        icon: DollarSign,
        permission: 'payment',
        requiresRetreat: true,
        label: 'sidebar.payments'
      }
    ],
    position: 'top'
  },
  {
    category: 'communications',
    items: [
      {
        name: 'message-templates',
        routeName: 'message-templates',
        icon: Settings,
        permission: 'messageTemplate',
        requiresRetreat: true,
        label: 'sidebar.settings.messageTemplates'
      },
      {
        name: 'message-sequences',
        routeName: 'message-sequences',
        icon: MessageSquare,
        permission: 'messageTemplate',
        requiresRetreat: true,
        label: 'sidebar.settings.messageSequences'
      },
      {
        name: 'communication-dashboard',
        routeName: 'communication-dashboard',
        icon: Activity,
        permission: 'messageTemplate',
        requiresRetreat: true,
        label: 'sidebar.settings.communicationDashboard'
      },
      {
        name: 'follow-up',
        routeName: 'follow-up',
        icon: UserCheck,
        permission: 'messageTemplate',
        requiresRetreat: true,
        label: 'sidebar.settings.followUp'
      },
      {
        name: 'palancas',
        routeName: 'palancas',
        icon: HandHeart,
        permission: 'participant',
        requiresRetreat: true,
        label: 'sidebar.palancas'
      },
      {
        // Read-only WhatsApp inbox (specs/whatsapp-inbox)
        name: 'wa-inbox',
        routeName: 'wa-inbox',
        icon: MessageCircle,
        permission: 'whatsappInbox',
        permissionOperation: 'read',
        requiresRetreat: true,
        label: 'sidebar.waInbox'
      },
      {
        name: 'special-cases',
        routeName: 'special-cases',
        icon: Flag,
        permission: 'participant',
        permissionOperation: 'health',
        requiresRetreat: true,
        label: 'sidebar.specialCases'
      },
      {
        // Cartas de familias por email (specs/letters-email): permiso propio,
        // el contenido es sensible (no basta participant:read). Va después de
        // special-cases: ese test fija palancas→special-cases contiguos.
        name: 'letters',
        routeName: 'letters',
        icon: Mail,
        permission: 'letter',
        permissionOperation: 'read',
        requiresRetreat: true,
        label: 'sidebar.letters'
      }
    ],
    position: 'top'
  },
  {
    category: 'reports',
    items: [
      {
        name: 'notes',
        routeName: 'notes-and-meeting-points',
        icon: NotebookPen,
        requiresRetreat: true,
        label: 'sidebar.notesAndMeetingPoints'
      },
      {
        name: 'cancellations',
        routeName: 'cancellation-and-notes',
        icon: FileX,
        requiresRetreat: true,
        label: 'sidebar.cancellationAndNotes'
      },
      {
        name: 'bags-report',
        routeName: 'bags-report',
        icon: ShoppingBag,
        requiresRetreat: true,
        label: 'sidebar.bagsReport'
      },
      {
        name: 'shirts-report',
        routeName: 'shirts-report',
        icon: Shirt,
        requiresRetreat: true,
        label: 'sidebar.shirtsReport'
      },
      {
        name: 'walker-badges',
        routeName: 'walker-badges',
        icon: CreditCard,
        permission: 'participant',
        requiresRetreat: true,
        label: 'sidebar.walkerBadges'
      },
      {
        name: 'medicines-report',
        routeName: 'medicines-report',
        icon: Pill,
        permission: 'participant',
        permissionOperation: 'health',
        requiresRetreat: true,
        label: 'sidebar.medicinesReport'
      },
      {
        name: 'rooms',
        routeName: 'rooms',
        icon: Building,
        permission: 'house',
        requiresRetreat: true,
        label: 'sidebar.rooms'
      },
      {
        name: 'food',
        routeName: 'food',
        icon: Salad,
        permission: 'participant',
        permissionOperation: 'health',
        requiresRetreat: true,
        label: 'sidebar.food'
      }
    ],
    position: 'top'
  },
  {
    category: 'administration',
    items: [
      {
        name: 'role-management',
        routeName: 'role-management',
        icon: UserCog,
        requiresRetreat: true,
        label: 'sidebar.roleManagement'
      },
      {
        // Oversight, not a retreat report: it lives next to role management.
        // Visibility is decided by canReadDomainAudit (same rule as the API).
        name: 'domain-audit',
        routeName: 'domain-audit',
        icon: Activity,
        requiresRetreat: true,
        label: 'sidebar.audit'
      },
      {
        name: 'retreat-shirt-types',
        routeName: 'retreat-shirt-types',
        icon: Settings,
        requiresRetreat: true,
        label: 'sidebar.shirtTypes'
      },
    ],
    position: 'top'
  },
  {
    category: 'settings',
    items: [
      {
        name: 'global-message-templates',
        routeName: 'global-message-templates',
        icon: Globe,
        label: 'sidebar.settings.globalMessageTemplates',
        requiresRetreat: false,
        permission: 'superadmin'
      },
      {
        name: 'global-message-sequences',
        routeName: 'global-message-sequences',
        icon: Globe,
        label: 'sidebar.settings.globalMessageSequences',
        requiresRetreat: false,
        permission: 'superadmin'
      },
      {
        name: 'inventory-items',
        routeName: 'inventory-items',
        icon: Package,
        permission: 'inventoryItem',
        requiresRetreat: false,
        label: 'sidebar.settings.inventoryItems'
      },
      {
        name: 'schedule-template',
        routeName: 'schedule-template',
        icon: Clock,
        permission: 'scheduleTemplate',
        requiresRetreat: false,
        label: 'sidebar.scheduleTemplate'
      },
      {
        name: 'pre-retreat-task-template',
        routeName: 'pre-retreat-task-template',
        icon: ClipboardList,
        permission: 'preRetreatTaskTemplate',
        requiresRetreat: false,
        label: 'sidebar.preRetreatTaskTemplate'
      },
      {
        name: 'houses',
        routeName: 'houses',
        icon: Home,
        permission: 'house',
        requiresRetreat: false,
        label: 'sidebar.houses'
      },
      {
        name: 'telemetry',
        routeName: 'telemetry',
        icon: Activity,
        label: 'sidebar.telemetry',
        requiresRetreat: false,
        permission: 'superadmin'
      },
      {
        name: 'claude-access',
        routeName: 'claude-access',
        icon: Bot,
        requiresRetreat: false,
        label: 'sidebar.settings.claudeAccess'
      },
      {
        name: 'change-password',
        routeName: 'change-password',
        icon: KeyRound,
        requiresRetreat: false,
        label: 'sidebar.settings.changePassword'
      }
    ],
    position: 'bottom'
  }
];

const filteredMenuSections = computed(() => {
  const isSuperadmin = auth.userProfile?.roles?.some(role => role.role.name === 'superadmin') ?? false;
  return menuSections.map(section => {
    const filteredItems = section.items.filter(item => {
      if (item.requiresRetreat && !retreatStore.selectedRetreatId) return false;
      if (item.permission === 'superadmin' && !isSuperadmin) return false;

      if (item.name === 'communities') {
        const hasCommunities = communityStore.communities.length > 0;
        if (!isSuperadmin && !hasCommunities) return false;
      }

      if (item.name === 'role-management') {
        const hasUserManage = can.manage('user');
        if (!isSuperadmin && !hasUserManage) return false;
      }

      // MCP (specs/mcp-server, A1): superadmin o admin de algún retiro.
      if (item.name === 'claude-access') {
        const isAdminSomewhere =
          isSuperadmin ||
          (auth.userProfile?.roles ?? []).some(
            (detail) => detail.role?.name === 'admin' && (detail.retreats?.length ?? 0) > 0,
          );
        if (!isAdminSomewhere) return false;
      }

      if (item.name === 'domain-audit' && !canReadDomainAudit.value) return false;

      if (item.permission && item.permission !== 'superadmin' && item.name !== 'role-management' && item.name !== 'communities') {
        const operation = item.permissionOperation ?? 'read';
        if (!isSuperadmin) {
          // superadmin siempre ve todos los menús. Para el resto, el mismo set
          // combinado (global + rol del retiro) contra el que valida el API:
          // los items de retiro ya no usan retreatOnlyPermissions, que ocultaba
          // menús a usuarios con un permiso global (p.ej. participant:health)
          // que el backend sí acepta.
          const hasPermission =
            operation === 'read'
              ? can.read(item.permission)
              : canAccessResource(item.permission, operation);
          if (!hasPermission) return false;
        }
      }

      if (searchQuery.value.trim()) {
        const query = searchQuery.value.toLowerCase();
        const translatedLabel = t(item.label).toLowerCase();
        return translatedLabel.includes(query) || item.name.toLowerCase().includes(query);
      }

      return true;
    });

    return {
      ...section,
      items: filteredItems,
      isVisible: filteredItems.length > 0
    };
  }).filter(section => section.isVisible);
});

// Split top sections into retreat vs non-retreat
// Inside a community (communities/:id/*) the flat community section is replaced
// by the context section listing that community's sub-pages. While searching
// the flat one comes back: the context section doesn't take part in the filter.
const isInCommunityContext = computed(() =>
  String(route.name ?? '').startsWith('community-') && !!route.params.id
);
const hideFlatCommunitySection = computed(() =>
  isInCommunityContext.value && !searchQuery.value.trim()
);
const topNonRetreatSections = computed(() =>
  filteredMenuSections.value
    .filter(s => s.position === 'top' && !RETREAT_CATEGORIES.includes(s.category))
    .filter(s => !(hideFlatCommunitySection.value && s.category === 'community'))
);

const topRetreatSections = computed(() =>
  filteredMenuSections.value.filter(s => s.position === 'top' && RETREAT_CATEGORIES.includes(s.category))
);

const allMenuItems = computed(() => {
  return filteredMenuSections.value.flatMap(section => section.items);
});

// Favorites section rows: pinned route names joined against the items that
// survived gating, in the user's pin order (not menu order). A favorite the
// user can't see in its real section never appears here either. Hidden
// entirely while searching — the search already filters the real sections.
const visibleFavoriteItems = computed<MenuItem[]>(() => {
  if (searchQuery.value.trim()) return [];
  const favorites = menuFavoritesStore.favoriteMenuItems;
  if (!favorites.length) return [];
  return favorites
    .map(routeName => allMenuItems.value.find(item => item.routeName === routeName))
    .filter((item): item is MenuItem => Boolean(item));
});

// Pin suggestions for the favorites-header popover: the same join as the
// favorites rows, over the store's suggestion route names — a suggestion the
// user can't currently see never gets offered. `views` rides along from
// telemetry so the popover can explain why the route is offered (0 = default
// entry with no history; the count is hidden then).
const suggestedItems = computed<Array<MenuItem & { views: number }>>(() => {
  const byRoute = new Map(allMenuItems.value.map(item => [item.routeName, item]));
  return menuFavoritesStore.suggestions
    .map(suggestion => {
      const item = byRoute.get(suggestion.route);
      return item ? { ...item, views: suggestion.views } : null;
    })
    .filter((item): item is MenuItem & { views: number } => Boolean(item));
});

// Hover-intent for the suggestions popover (desktop): hold the header for
// ~400ms to open, leave for ~250ms to close, and moving into the portaled
// content cancels the close. Touch/keyboard use the + button instead.
const suggestionsOpen = ref(false);
let suggestionsOpenTimer: ReturnType<typeof setTimeout> | null = null;
let suggestionsCloseTimer: ReturnType<typeof setTimeout> | null = null;
const clearSuggestionsTimers = () => {
  if (suggestionsOpenTimer) clearTimeout(suggestionsOpenTimer);
  if (suggestionsCloseTimer) clearTimeout(suggestionsCloseTimer);
  suggestionsOpenTimer = null;
  suggestionsCloseTimer = null;
};
const hoverSuggestions = () => {
  if (!suggestedItems.value.length) return;
  if (suggestionsCloseTimer) clearTimeout(suggestionsCloseTimer);
  suggestionsCloseTimer = null;
  if (!suggestionsOpen.value) {
    suggestionsOpenTimer = setTimeout(() => {
      suggestionsOpen.value = true;
    }, 400);
  }
};
const cancelSuggestionsClose = () => {
  if (suggestionsCloseTimer) clearTimeout(suggestionsCloseTimer);
  suggestionsCloseTimer = null;
};
const leaveSuggestions = () => {
  if (suggestionsOpenTimer) clearTimeout(suggestionsOpenTimer);
  suggestionsOpenTimer = null;
  suggestionsCloseTimer = setTimeout(() => {
    suggestionsOpen.value = false;
  }, 250);
};
// Pinning the last suggestion empties the popover — close it instead of
// leaving a floating title with nothing to pin.
watch(suggestedItems, (items) => {
  if (!items.length) suggestionsOpen.value = false;
});
onBeforeUnmount(clearSuggestionsTimers);

const currentActiveSection = computed(() => {
  const currentRouteName = route.name as string;
  return filteredMenuSections.value.find(section =>
    section.items.some(item => item.routeName === currentRouteName)
  )?.category;
});

// Auto-expand retreat group when navigating to a retreat route
watch(currentActiveSection, (section) => {
  if (section && RETREAT_CATEGORIES.includes(section) && isRetreatGroupCollapsed.value) {
    isRetreatGroupCollapsed.value = false;
  }
});

const isSectionCollapsed = (category: string) => {
  // When searching, always show all sections expanded
  if (searchQuery.value.trim()) return false;

  if (isCollapsedView.value) {
    if (expandedWhenCollapsed.value === category) return false;
    if (currentActiveSection.value === category) return false;
    return true;
  }
  // A category without a key counts as COLLAPSED (initSidebarAccordion seeds
  // every rendered category; before the store migration a missing key fell
  // through to "open" and could never be closed by the accordion).
  return collapsedSections.value[category] ?? true;
};

const toggleSection = (category: string) => {
  if (isCollapsedView.value) {
    if (expandedWhenCollapsed.value === category) {
      expandedWhenCollapsed.value = null;
    } else {
      expandedWhenCollapsed.value = category;
    }
    return;
  }

  const isOpen = uiStore.toggleSidebarSection(category);

  // If opening a non-retreat section, collapse the retreat group
  // If opening a retreat sub-section, collapse non-retreat sections (done in the store)
  if (isOpen && !RETREAT_CATEGORIES.includes(category)) {
    isRetreatGroupCollapsed.value = true;
  }
};

const getGlobalItemIndex = (item: MenuItem) => {
  return allMenuItems.value.findIndex(menuItem => menuItem.name === item.name);
};

const setFocusedIndex = (item: MenuItem, source: 'mouse' | 'keyboard' = 'keyboard') => {
  const index = getGlobalItemIndex(item);
  if (index !== -1) {
    focusedIndex.value = index;
    focusSource.value = source;
  }
};

// Leaving an item with the mouse must not leave the focus ring stuck on it
// (it looked identical to the active item). Keyboard focus survives untouched.
const clearMouseFocus = () => {
  if (focusSource.value === 'mouse') {
    focusedIndex.value = -1;
    focusSource.value = null;
  }
};

const isItemFocused = (item: MenuItem) => {
  return focusSource.value === 'keyboard' && focusedIndex.value === getGlobalItemIndex(item);
};

const focusedMenuItem = computed(() => {
  if (focusedIndex.value >= 0 && focusedIndex.value < allMenuItems.value.length) {
    return allMenuItems.value[focusedIndex.value];
  }
  return null;
});

const handleLogout = async () => {
  // Changes made without signal stay on the phone after logout and are sent on
  // the next login of the same user; say so before leaving (specs/offline-mode).
  const pending = pendingOps().length;
  if (pending > 0 && !window.confirm(t('offline.logoutPending', { n: pending }))) return;
  await auth.logout();
  router.push('/login');
};

const openSearch = () => {
  isSearchOpen.value = true;
  if (isCollapsedView.value) {
    uiStore.toggleSidebar();
  }
  nextTick(() => {
    searchInput.value?.focus();
  });
};

const closeSearch = () => {
  searchQuery.value = '';
  focusedIndex.value = -1;
  focusSource.value = null;
  isSearchOpen.value = false;
};

const clearSearch = () => {
  searchQuery.value = '';
  focusedIndex.value = -1;
  focusSource.value = null;
  nextTick(() => {
    searchInput.value?.focus();
  });
};

const handleSearch = () => {
  if (searchQuery.value.trim()) {
    focusedIndex.value = 0;
    focusSource.value = 'keyboard';
  } else {
    focusedIndex.value = -1;
    focusSource.value = null;
  }
};

const handleSearchKeydown = () => {
  if (allMenuItems.value.length > 0) {
    focusedIndex.value = 0;
    focusSource.value = 'keyboard';
    isSearchFocused.value = false;
    sidebarRef.value?.focus();
  }
};

// Arrow navigation only lands on rendered items: collapsed sections are
// skipped, and so is the flat community section while the context one
// replaces it (allMenuItems still lists its items).
const isSectionNavigable = (category: string) =>
  !isSectionCollapsed(category) && !(hideFlatCommunitySection.value && category === 'community');

const navigateUp = () => {
  if (allMenuItems.value.length === 0) return;
  let newIndex = focusedIndex.value <= 0 ? allMenuItems.value.length - 1 : focusedIndex.value - 1;
  let attempts = 0;
  while (attempts < allMenuItems.value.length) {
    const item = allMenuItems.value[newIndex];
    const section = filteredMenuSections.value.find(s => s.items.some(i => i.name === item.name));
    if (section && isSectionNavigable(section.category)) {
      focusedIndex.value = newIndex;
      focusSource.value = 'keyboard';
      scrollFocusedItemIntoView();
      return;
    }
    newIndex = newIndex <= 0 ? allMenuItems.value.length - 1 : newIndex - 1;
    attempts++;
  }
};

const navigateDown = () => {
  if (allMenuItems.value.length === 0) return;
  let newIndex = focusedIndex.value >= allMenuItems.value.length - 1 ? 0 : focusedIndex.value + 1;
  let attempts = 0;
  while (attempts < allMenuItems.value.length) {
    const item = allMenuItems.value[newIndex];
    const section = filteredMenuSections.value.find(s => s.items.some(i => i.name === item.name));
    if (section && isSectionNavigable(section.category)) {
      focusedIndex.value = newIndex;
      focusSource.value = 'keyboard';
      scrollFocusedItemIntoView();
      return;
    }
    newIndex = newIndex >= allMenuItems.value.length - 1 ? 0 : newIndex + 1;
    attempts++;
  }
};

const activateCurrentItem = () => {
  if (focusedMenuItem.value) {
    const routesRequiringId = [
      'retreat-dashboard',
      'bed-assignments',
      'responsibilities',
      'inventory',
      'role-management',
      'reception'
    ];
    const params = routesRequiringId.includes(focusedMenuItem.value.routeName)
      ? { id: retreatStore.selectedRetreatId }
      : undefined;
    router.push({
      name: focusedMenuItem.value.routeName,
      params
    });
  }
};

const handleEscape = () => {
  focusedIndex.value = -1;
  focusSource.value = null;
  searchQuery.value = '';
  isSearchOpen.value = false;
};

const scrollFocusedItemIntoView = () => {
  nextTick(() => {
    const focusedElement = document.querySelector(`[data-menu-item-index="${focusedIndex.value}"]`);
    if (focusedElement) {
      focusedElement.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  });
};

const getCategoryTitle = (category?: string) => {
  if (!category) return '';
  return `sidebar.sections.${category}`;
};

const getRouteWithParams = (item: MenuItem) => {
  const route: any = { name: item.routeName };
  const routesRequiringId = [
    'retreat-dashboard',
    'bed-assignments',
    'responsibilities',
    'inventory',
    'role-management',
    'santisimo',
    'reception',
    'minuto-a-minuto',
    'pre-retreat-tasks',
    'retreat-preparations',
    'letters',
    'server-briefing'
  ];
  if (item.routeName && routesRequiringId.includes(item.routeName)) {
    if (!retreatStore.selectedRetreatId) return null;
    route.params = { id: retreatStore.selectedRetreatId };
  }
  return route;
};

// Header-absorbed handlers
const handleEditRetreat = async (retreatData: Partial<Retreat> & { id: string; _refreshBeds?: boolean }) => {
  try {
    const { _refreshBeds, ...data } = retreatData;
    await retreatStore.updateRetreat(data as Retreat, _refreshBeds);
    isEditModalOpen.value = false;
    // Editing the retreat can change charge inputs (mealCost, cost,
    // serverFeeAmount, retreat_type): paymentRemaining/breakdown of the
    // in-memory participant rows goes stale until the next full refetch, and
    // MessageDialog resolves {participant.paymentRemaining} from those rows.
    // Refresh the list so balances match what the server now computes.
    participantStore.fetchParticipants().catch(() => {});
  } catch (err) {
    console.error('Failed to update retreat:', err);
  }
};

watch(isSidebarCollapsed, (isCollapsed) => {
  if (!isCollapsed) {
    expandedWhenCollapsed.value = null;
  }
});

onMounted(() => {
  uiStore.initSidebarAccordion(menuSections.map(section => section.category));

  // Fetch retreats (moved from Header)
  retreatStore.fetchRetreats();

  if (auth.isAuthenticated) {
    communityStore.fetchCommunities().catch(err => {
      console.error('Failed to fetch communities for sidebar:', err);
    });
    // loadFavorites never rejects (it toasts on failure internally).
    menuFavoritesStore.loadFavorites();
  }

  const handleKeyDown = (event: KeyboardEvent) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'b') {
      event.preventDefault();
      uiStore.toggleSidebar();
    }
  };

  document.addEventListener('keydown', handleKeyDown);

  return () => {
    document.removeEventListener('keydown', handleKeyDown);
  };
});
</script>

<style scoped>
.header-fade-enter-active,
.header-fade-leave-active {
  transition: opacity 0.2s ease;
}
.header-fade-enter-from,
.header-fade-leave-to {
  opacity: 0;
}
</style>
