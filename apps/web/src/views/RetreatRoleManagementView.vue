<template>
  <div class="p-4">
    <div class="flex items-center justify-between mb-6">
      <div>
        <h1 class="text-2xl font-bold">Gestión de Roles del Retiro</h1>
        <p class="text-gray-600">Administra roles, invitaciones y permisos personalizados</p>
        <p class="text-sm text-blue-600 mt-1">
          Retiro seleccionado: ID {{ retreatId }}
        </p>
      </div>
      <div class="flex gap-2">
        <Button :disabled="!isRetreatCreator" variant="outline" @click="quickAssignOpen = true">
          <ShieldPlus class="w-4 h-4 mr-2" />
          Asignación Rápida
        </Button>
        <Button @click="openInviteModal" :disabled="!isRetreatCreator">
          <UserPlus class="w-4 h-4 mr-2" />
          Invitar Usuario
        </Button>
        <Button @click="refreshData" variant="outline">
          <RefreshCw class="w-4 h-4 mr-2" />
          Actualizar
        </Button>
      </div>
    </div>

    <!-- Role Requests Section -->
    <Card class="mb-6">
      <CardHeader>
        <CardTitle class="flex items-center">
          <UserCheck class="w-5 h-5 mr-2" />
          Solicitudes de Rol
          <Badge v-if="pendingRequests.length > 0" variant="secondary" class="ml-2">
            {{ pendingRequests.length }} pendientes
          </Badge>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div v-if="pendingRequests.length === 0" class="text-center py-8 text-gray-500">
          No hay solicitudes de rol pendientes
        </div>
        <div v-else class="space-y-4">
          <div v-for="request in pendingRequests" :key="request.id"
               class="border rounded-lg p-4 bg-gray-50">
            <div class="flex items-start justify-between">
              <div class="flex-1">
                <div class="flex items-center gap-2 mb-2">
                  <span class="font-medium">Usuario ID: {{ request.userId }}</span>
                  <Badge variant="outline">{{ request.requestedRole }}</Badge>
                  <Badge variant="secondary">Pendiente</Badge>
                </div>
                <p v-if="request.message" class="text-sm text-gray-600 mb-2">
                  "{{ request.message }}"
                </p>
                <p class="text-xs text-gray-500">
                  Solicitado el {{ formatDate(request.requestedAt) }}
                </p>
              </div>
              <div class="flex gap-2">
                <Button size="sm" @click="approveRequest(request)" variant="default">
                  <Check class="w-4 h-4" />
                </Button>
                <Button size="sm" @click="rejectRequest(request)" variant="destructive">
                  <X class="w-4 h-4" />
                </Button>
              </div>
            </div>
          </div>
        </div>
      </CardContent>
    </Card>

    <!-- Current Users Section -->
    <Card>
      <CardHeader>
        <div class="flex items-center justify-between">
          <div>
            <CardTitle class="flex items-center">
              <Users class="w-5 h-5 mr-2" />
              Usuarios en el Retiro
              <Badge variant="outline" class="ml-2">
                {{ retreatUsers.length }} total
              </Badge>
            </CardTitle>
            <CardDescription>
              Lista de usuarios con acceso a este retiro y sus roles asignados
            </CardDescription>
          </div>
          <div class="flex items-center gap-2">
            <Input
              v-model="searchQuery"
              placeholder="Buscar usuario..."
              class="w-64"
            >
              <template #prefix>
                <Search class="w-4 h-4 text-gray-400" />
              </template>
            </Input>
            <Select v-model="statusFilter">
              <SelectTrigger class="w-40">
                <SelectValue placeholder="Estado" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Todos</SelectItem>
                <SelectItem value="active">Activos</SelectItem>
                <SelectItem value="pending">Pendientes</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <div v-if="filteredUsers.length === 0" class="text-center py-8 text-gray-500">
          {{ retreatUsers.length === 0 ? 'No hay usuarios asignados a este retiro' : 'No se encontraron usuarios' }}
        </div>
        <div v-else class="space-y-3">
          <div v-for="assignment in filteredUsers" :key="assignment.user.id"
               class="border rounded-lg p-4 hover:bg-gray-50 transition-colors">
            <div class="flex items-start gap-4">
              <!-- Avatar -->
              <Avatar class="h-12 w-12 flex-shrink-0">
                <AvatarImage v-if="assignment.user.photo" :src="assignment.user.photo" />
                <AvatarFallback>
                  {{ getInitials(assignment.user.displayName) }}
                </AvatarFallback>
              </Avatar>

              <!-- User Info -->
              <div class="flex-1 min-w-0">
                <div class="flex items-center gap-2 flex-wrap mb-1">
                  <h3 class="font-semibold text-base">
                    {{ assignment.user.displayName }}
                  </h3>
                  <Badge :variant="getRoleBadgeVariant(assignment.role.name)">
                    {{ getRoleDisplayName(assignment.role.name) }}
                  </Badge>
                  <Badge :variant="getStatusBadgeVariant(assignment.status)">
                    <span v-if="assignment.status === 'pending'" class="flex items-center gap-1">
                      <Clock class="w-3 h-3" />
                      {{ getStatusText(assignment.status) }}
                    </span>
                    <span v-else>{{ getStatusText(assignment.status) }}</span>
                  </Badge>
                  <Badge v-if="assignment.user.isPending" variant="outline" class="text-amber-600 border-amber-600">
                    <Mail class="w-3 h-3 mr-1" />
                    Pendiente de aceptación
                  </Badge>
                </div>

                <div class="flex items-center gap-2 text-sm text-gray-600 mb-2">
                  <Mail class="w-4 h-4" />
                  <span>{{ assignment.user.email }}</span>
                </div>

                <!-- Inviter & Expiration Info -->
                <div class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-500">
                  <span v-if="assignment.inviter" class="flex items-center gap-1">
                    <UserPlus class="w-3 h-3" />
                    Invitado por <span class="font-medium">{{ assignment.inviter.displayName }}</span>
                  </span>
                  <span class="flex items-center gap-1">
                    <Calendar class="w-3 h-3" />
                    Invitado el {{ formatDate(assignment.invitedAt) }}
                  </span>
                  <span v-if="assignment.expiresAt" class="flex items-center gap-1 text-amber-600">
                    <Clock class="w-3 h-3" />
                    Expira el {{ formatDate(assignment.expiresAt) }}
                  </span>
                </div>
              </div>

              <!-- Actions -->
              <div class="flex flex-col gap-2">
                <Button
                  v-if="isRetreatCreator && assignment.user.id !== currentUserId"
                  size="sm"
                  @click="openPermissionOverrides(assignment)"
                  variant="outline">
                  <Settings class="w-4 h-4" />
                </Button>
                <Button
                  v-if="isRetreatCreator && assignment.user.id !== currentUserId"
                  size="sm"
                  @click="removeUser(assignment)"
                  variant="destructive">
                  <UserMinus class="w-4 h-4" />
                </Button>
              </div>
            </div>
          </div>
        </div>
      </CardContent>
    </Card>

    <!-- Invite Users Modal -->
    <InviteUsersModal
      :is-open="showInviteModal"
      :retreat-id="retreatId"
      @close="showInviteModal = false"
      @invited="loadData"
    />

    <!-- Permission Overrides Modal -->
    <Dialog :open="showPermissionModal" @update:open="showPermissionModal = $event">
      <DialogContent class="sm:max-w-[600px]">
        <DialogHeader>
          <DialogTitle>Permisos Personalizados</DialogTitle>
          <DialogDescription>
            Gestiona permisos personalizados para el usuario: {{ selectedUser?.user.displayName }}
          </DialogDescription>
        </DialogHeader>
        <div class="space-y-4">
          <div class="flex items-center justify-between">
            <span class="text-sm font-medium">Permisos Personalizados</span>
            <Button size="sm" @click="addPermissionOverride">
              <Plus class="w-4 h-4 mr-1" />
              Agregar Permiso
            </Button>
          </div>
          
          <div v-if="permissionOverrides.length === 0" class="text-center py-4 text-gray-500">
            No hay permisos personalizados configurados
          </div>
          
          <div v-else class="space-y-2">
            <div v-for="(override, index) in permissionOverrides" :key="index" 
                 class="flex items-center gap-2 p-3 border rounded">
              <Select v-model="override.resource" class="flex-1">
                <SelectTrigger>
                  <SelectValue placeholder="Recurso" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem v-for="resource in availableResources" :key="resource" :value="resource">
                    {{ resource }}
                  </SelectItem>
                </SelectContent>
              </Select>
              
              <Select v-model="override.operation" class="flex-1">
                <SelectTrigger>
                  <SelectValue placeholder="Operación" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem v-for="operation in availableOperations" :key="operation" :value="operation">
                    {{ operation }}
                  </SelectItem>
                </SelectContent>
              </Select>
              
              <Switch v-model="override.granted" />
              <span class="text-sm">{{ override.granted ? 'Permitir' : 'Denegar' }}</span>
              
              <Button size="sm" variant="ghost" @click="removePermissionOverride(index)">
                <X class="w-4 h-4" />
              </Button>
            </div>
          </div>
          
          <div class="grid grid-cols-2 gap-4">
            <div>
              <Label for="expiresAt">Expira</Label>
              <Input id="expiresAt" v-model="overridesForm.expiresAt" type="datetime-local" />
            </div>
            <div>
              <Label for="reason">Razón</Label>
              <Input id="reason" v-model="overridesForm.reason" placeholder="Opcional" />
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" @click="showPermissionModal = false">
            Cancelar
          </Button>
          <Button @click="savePermissionOverrides">
            Guardar Cambios
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <!-- Request Action Modal -->
    <Dialog :open="showRequestModal" @update:open="showRequestModal = $event">
      <DialogContent class="sm:max-w-[425px]">
        <DialogHeader>
          <DialogTitle>
            {{ requestAction === 'approve' ? 'Aprobar Solicitud' : 'Rechazar Solicitud' }}
          </DialogTitle>
          <DialogDescription>
            {{ requestAction === 'approve' 
              ? '¿Estás seguro de aprobar esta solicitud de rol?' 
              : 'Por favor, proporciona una razón para rechazar esta solicitud.' }}
          </DialogDescription>
        </DialogHeader>
        <form @submit.prevent="processRequestAction">
          <div v-if="requestAction === 'reject'" class="grid gap-4 py-4">
            <div class="grid grid-cols-4 items-center gap-4">
              <Label for="rejectionReason" class="text-right">Razón</Label>
              <Textarea id="rejectionReason" v-model="requestForm.rejectionReason" 
                        class="col-span-3" required placeholder="Explica por qué se rechaza la solicitud" />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" @click="showRequestModal = false">
              Cancelar
            </Button>
            <Button :variant="requestAction === 'approve' ? 'default' : 'destructive'" 
                    type="submit" :disabled="requestAction === 'reject' && !requestForm.rejectionReason">
              {{ requestAction === 'approve' ? 'Aprobar' : 'Rechazar' }}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>

    <!-- Remove User Confirmation Dialog -->
    <Dialog :open="showRemoveUserModal" @update:open="showRemoveUserModal = $event">
      <DialogContent class="sm:max-w-[425px]">
        <DialogHeader>
          <DialogTitle>Confirmar Eliminación</DialogTitle>
          <DialogDescription>
            ¿Estás seguro de que quieres eliminar al usuario
            <span class="font-semibold">{{ userToRemove?.user.displayName }}</span>
            de este retiro?
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" @click="showRemoveUserModal = false">
            Cancelar
          </Button>
          <Button variant="destructive" @click="confirmRemoveUser">
            Eliminar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <!-- Quick Assign Dialog -->
    <Dialog :open="quickAssignOpen" @update:open="quickAssignOpen = $event">
      <DialogContent class="sm:max-w-[450px]">
        <DialogHeader>
          <DialogTitle>Asignación Rápida de Rol</DialogTitle>
          <DialogDescription>
            Busca un usuario y asígnale un rol en este retiro
          </DialogDescription>
        </DialogHeader>

        <div class="space-y-4">
          <!-- Step 1: User search (when no user selected) -->
          <div v-if="!quickSelectedUser">
            <Command
              v-model:search-term="quickSearchQuery"
              :filter-function="(_list: string[], _term: string) => _list"
              class="border rounded-lg"
            >
              <CommandInput placeholder="Buscar usuario por nombre o email..." />
              <CommandList class="max-h-[200px]">
                <CommandEmpty>
                  {{ quickSearchQuery.length < 2 ? 'Escribe al menos 2 caracteres...' : 'No se encontraron usuarios' }}
                </CommandEmpty>
                <CommandGroup v-if="quickSearchResults.length > 0" heading="Usuarios">
                  <CommandItem
                    v-for="user in quickSearchResults"
                    :key="user.id"
                    :value="user.id"
                    class="flex items-center gap-3 cursor-pointer"
                    @select="quickSelectUser(user)"
                  >
                    <Avatar class="h-8 w-8 flex-shrink-0">
                      <AvatarImage v-if="user.photo" :src="user.photo" />
                      <AvatarFallback class="text-xs">
                        {{ getInitials(user.displayName) }}
                      </AvatarFallback>
                    </Avatar>
                    <div class="flex flex-col min-w-0">
                      <span class="text-sm font-medium truncate">{{ user.displayName }}</span>
                      <span class="text-xs text-gray-500 truncate">{{ user.email }}</span>
                    </div>
                  </CommandItem>
                </CommandGroup>
              </CommandList>
            </Command>
          </div>

          <!-- Step 2: Selected user card + role selector -->
          <div v-else class="space-y-4">
            <div class="flex items-center gap-3 p-3 border rounded-lg bg-gray-50">
              <Avatar class="h-10 w-10 flex-shrink-0">
                <AvatarImage v-if="quickSelectedUser.photo" :src="quickSelectedUser.photo" />
                <AvatarFallback>
                  {{ getInitials(quickSelectedUser.displayName) }}
                </AvatarFallback>
              </Avatar>
              <div class="flex-1 min-w-0">
                <p class="text-sm font-medium truncate">{{ quickSelectedUser.displayName }}</p>
                <p class="text-xs text-gray-500 truncate">{{ quickSelectedUser.email }}</p>
              </div>
              <Button size="sm" variant="ghost" @click="quickSelectedUser = null; quickSelectedRole = ''">
                Cambiar
              </Button>
            </div>

            <div>
              <Label>Rol a asignar</Label>
              <Select v-model="quickSelectedRole">
                <SelectTrigger class="mt-1">
                  <SelectValue placeholder="Seleccionar rol..." />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem
                    v-for="role in quickAvailableRoles"
                    :key="role.name"
                    :value="role.name"
                  >
                    {{ getRoleDisplayName(role.name) }}
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" @click="quickAssignOpen = false">
            Cancelar
          </Button>
          <Button
            :disabled="!quickSelectedUser || !quickSelectedRole || quickAddLoading"
            @click="confirmQuickAssign"
          >
            Confirmar Asignación
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useToast } from '@repo/ui'
import {
  Card, CardHeader, CardTitle, CardDescription, CardContent,
  Button, Badge, Dialog, DialogContent, DialogHeader, DialogTitle,
  DialogDescription, DialogFooter, Label, Input, Select, SelectTrigger,
  SelectValue, SelectContent, SelectGroup, SelectItem, Textarea, Switch,
  Avatar, AvatarImage, AvatarFallback,
  Command, CommandInput, CommandList, CommandGroup, CommandItem, CommandEmpty
} from '@repo/ui'
import {
  UserPlus, RefreshCw, UserCheck, Users, Check, X, Clock, Shield,
  Settings, UserMinus, Plus, Search, Calendar, Mail, ShieldPlus
} from 'lucide-vue-next'
import InviteUsersModal from '@/components/InviteUsersModal.vue'
import { useAuthStore } from '@/stores/authStore'
import { useRetreatStore } from '@/stores/retreatStore'
import api, { searchUsers } from '@/services/api'
import type {
  RoleRequest,
  UserRetreat,
  PermissionOverride,
  User
} from '@repo/types'
import { formatDate } from '@repo/utils'

const route = useRoute()
const router = useRouter()
const { toast } = useToast()
const authStore = useAuthStore()
const retreatStore = useRetreatStore()

const retreatId = computed(() => route.params.id as string)
const currentUserId = computed(() => authStore.user?.id || '')

// API Response Type
interface RetreatUserAssignment {
  user: User & {
    isPending?: boolean
    invitationToken?: string | null
    invitationExpiresAt?: string | null
  }
  role: {
    id: number
    name: string
    description: string
  }
  inviter: User | null
  status: 'active' | 'pending' | 'expired' | 'revoked'
  invitedAt: string
  expiresAt: string | null
}

// State
const retreatUsers = ref<RetreatUserAssignment[]>([])
const pendingRequests = ref<RoleRequest[]>([])
const showInviteModal = ref(false)
const showPermissionModal = ref(false)
const showRequestModal = ref(false)
const selectedUser = ref<RetreatUserAssignment | null>(null)
const selectedRequest = ref<RoleRequest | null>(null)
const requestAction = ref<'approve' | 'reject'>('approve')
const searchQuery = ref('')
const statusFilter = ref<'all' | 'active' | 'pending'>('all')

// Remove User confirmation state
const showRemoveUserModal = ref(false)
const userToRemove = ref<RetreatUserAssignment | null>(null)

// Quick Assign state
const quickAssignOpen = ref(false)
const quickSearchQuery = ref('')
const quickSearchResults = ref<User[]>([])
const quickAddLoading = ref(false)
const quickSelectedUser = ref<User | null>(null)
const quickSelectedRole = ref('')
const quickAvailableRoles = ref<{ name: string; description: string }[]>([])
let quickSearchTimeout: ReturnType<typeof setTimeout> | null = null
let quickSearchGeneration = 0

onBeforeUnmount(() => {
  if (quickSearchTimeout) clearTimeout(quickSearchTimeout)
})

// Forms

const requestForm = ref({
  rejectionReason: ''
})

const overridesForm = ref({
  expiresAt: '',
  reason: ''
})

const permissionOverrides = ref<PermissionOverride[]>([])

const availableResources = Object.values([
  'house', 'inventoryItem', 'retreat', 'participant', 'user', 'table', 'payment'
])

const availableOperations = ['create', 'read', 'update', 'delete', 'list']

// Computed
const isSuperadmin = computed(() =>
  authStore.userProfile?.roles?.some(role => role.role.name === 'superadmin') ?? false
)

const isRetreatCreator = computed(() => {
  if (isSuperadmin.value) return true
  const retreat = retreatStore.selectedRetreat
  if (!retreat || !currentUserId.value) return false
  return retreat.createdBy === currentUserId.value
})

const filteredUsers = computed(() => {
  let filtered = retreatUsers.value

  // Filter by status
  if (statusFilter.value !== 'all') {
    filtered = filtered.filter(u => u.status === statusFilter.value)
  }

  // Filter by search query
  if (searchQuery.value.trim()) {
    const query = searchQuery.value.toLowerCase()
    filtered = filtered.filter(u =>
      u.user.displayName?.toLowerCase().includes(query) ||
      u.user.email?.toLowerCase().includes(query) ||
      u.role.name.toLowerCase().includes(query)
    )
  }

  return filtered
})

// Methods
const loadData = async () => {
  try {
    const [usersResponse, requestsResponse] = await Promise.all([
      api.get(`/retreat-roles/retreat/${retreatId.value}/users`),
      api.get(`/role-requests/retreat/${retreatId.value}`)
    ])

    retreatUsers.value = usersResponse.data
    pendingRequests.value = requestsResponse.data.filter((r: any) => r.status === 'pending')
  } catch (error) {
    toast({
      title: 'Error',
      description: 'No se pudo cargar la información del retiro',
      variant: 'destructive'
    })
  }
}

const refreshData = () => {
  loadData()
}

const openInviteModal = () => {
  showInviteModal.value = true
}

// Quick Assign
const quickSelectUser = (user: User) => {
  quickSelectedUser.value = user
  quickSearchQuery.value = ''
  quickSearchResults.value = []
}

const fetchQuickRoles = async () => {
  if (quickAvailableRoles.value.length > 0) return
  try {
    const response = await api.get('/retreat-roles/roles')
    quickAvailableRoles.value = response.data
  } catch {
    quickAvailableRoles.value = []
  }
}

const confirmQuickAssign = async () => {
  if (!quickSelectedUser.value || !quickSelectedRole.value || quickAddLoading.value) return
  quickAddLoading.value = true

  try {
    // By id: the user search leaves out the email of anyone who keeps it
    // private, so sending the email failed for most people
    await api.post(`/retreat-roles/${retreatId.value}/invite`, {
      userId: quickSelectedUser.value.id,
      roleName: quickSelectedRole.value
    })

    toast({
      title: 'Rol asignado',
      description: `${quickSelectedUser.value.displayName} ha sido agregado como ${getRoleDisplayName(quickSelectedRole.value)}`
    })

    quickAssignOpen.value = false
    loadData()
  } catch (error: any) {
    toast({
      title: 'Error',
      description: error.response?.data?.error || error.response?.data?.message || 'No se pudo asignar el rol',
      variant: 'destructive'
    })
  } finally {
    quickAddLoading.value = false
  }
}

watch(quickSearchQuery, (query) => {
  if (quickSearchTimeout) clearTimeout(quickSearchTimeout)

  if (query.length < 2) {
    quickSearchResults.value = []
    return
  }

  quickSearchGeneration++
  const currentGeneration = quickSearchGeneration

  quickSearchTimeout = setTimeout(async () => {
    try {
      const results = (await searchUsers(query)).map((r: any) => r.user)
      if (currentGeneration === quickSearchGeneration) {
        quickSearchResults.value = results
      }
    } catch {
      if (currentGeneration === quickSearchGeneration) {
        quickSearchResults.value = []
      }
    }
  }, 300)
})

watch(quickAssignOpen, (open) => {
  if (open) {
    fetchQuickRoles()
  } else {
    quickSelectedUser.value = null
    quickSelectedRole.value = ''
    quickSearchQuery.value = ''
    quickSearchResults.value = []
  }
})

const approveRequest = async (request: RoleRequest) => {
  selectedRequest.value = request
  requestAction.value = 'approve'
  showRequestModal.value = true
}

const rejectRequest = async (request: RoleRequest) => {
  selectedRequest.value = request
  requestAction.value = 'reject'
  requestForm.value.rejectionReason = ''
  showRequestModal.value = true
}

const processRequestAction = async () => {
  if (!selectedRequest.value) return

  try {
    await api.put(`/role-requests/${selectedRequest.value.id}`, {
      status: requestAction.value,
      rejectionReason: requestForm.value.rejectionReason
    })

    toast({
      title: 'Solicitud procesada',
      description: `La solicitud ha sido ${requestAction.value === 'approve' ? 'aprobada' : 'rechazada'}`
    })

    showRequestModal.value = false
    loadData()
  } catch (error) {
    toast({
      title: 'Error',
      description: 'No se pudo procesar la solicitud',
      variant: 'destructive'
    })
  }
}

const openPermissionOverrides = async (user: RetreatUserAssignment) => {
  selectedUser.value = user
  showPermissionModal.value = true

  try {
    const response = await api.get(`/permission-overrides/retreats/${retreatId.value}/users/${user.user.id}/overrides`)
    permissionOverrides.value = response.data
  } catch (error) {
    permissionOverrides.value = []
  }
}

const addPermissionOverride = () => {
  permissionOverrides.value.push({
    resource: '',
    operation: '',
    granted: true
  })
}

const removePermissionOverride = (index: number) => {
  permissionOverrides.value.splice(index, 1)
}

const savePermissionOverrides = async () => {
  if (!selectedUser.value) return

  try {
    await api.post(`/permission-overrides/retreats/${retreatId.value}/users/${selectedUser.value.user.id}/overrides`, {
      overrides: permissionOverrides.value,
      reason: overridesForm.value.reason
    })

    toast({
      title: 'Permisos actualizados',
      description: 'Los permisos personalizados han sido guardados'
    })

    showPermissionModal.value = false
    loadData()
  } catch (error) {
    toast({
      title: 'Error',
      description: 'No se pudieron guardar los permisos',
      variant: 'destructive'
    })
  }
}

const removeUser = (assignment: RetreatUserAssignment) => {
  userToRemove.value = assignment
  showRemoveUserModal.value = true
}

const confirmRemoveUser = async () => {
  if (!userToRemove.value) return

  try {
    await api.delete(`/retreat-roles/${retreatId.value}/users/${userToRemove.value.user.id}`)

    toast({
      title: 'Usuario eliminado',
      description: `${userToRemove.value.user.displayName} ha sido eliminado del retiro`
    })

    showRemoveUserModal.value = false
    userToRemove.value = null
    loadData()
  } catch (error) {
    console.error('Error removing user:', error)
    toast({
      title: 'Error',
      description: 'No se pudo eliminar al usuario del retiro seleccionado',
      variant: 'destructive'
    })
  }
}

const getInitials = (name: string | null | undefined): string => {
  if (!name) return '??'
  return name
    .split(' ')
    .map(n => n[0])
    .join('')
    .toUpperCase()
    .slice(0, 2)
}

const getRoleDisplayName = (role: string): string => {
  const roleNames: Record<string, string> = {
    'superadmin': 'Superadministrador',
    'admin': 'Administrador',
    'coordinator': 'Coordinador',
    'viewer': 'Observador',
    'regular_server': 'Servidor',
    'treasurer': 'Tesorero',
    'logistics': 'Logística',
    'communications': 'Comunicaciones'
  }
  return roleNames[role] || role
}

const getRoleBadgeVariant = (role: string) => {
  const variants: Record<string, any> = {
    'superadmin': 'destructive',
    'admin': 'default',
    'coordinator': 'secondary',
    'viewer': 'outline',
    'regular_server': 'secondary',
    'treasurer': 'outline',
    'logistics': 'secondary',
    'communications': 'outline'
  }
  return variants[role] || 'outline'
}

const getStatusBadgeVariant = (status: string) => {
  const variants: Record<string, any> = {
    'pending': 'secondary',
    'active': 'default',
    'expired': 'destructive',
    'revoked': 'destructive'
  }
  return variants[status] || 'outline'
}

const getStatusText = (status: string) => {
  const texts: Record<string, string> = {
    'pending': 'Pendiente',
    'active': 'Activo',
    'expired': 'Expirado',
    'revoked': 'Revocado'
  }
  return texts[status] || status
}

onMounted(() => {
  loadData()
})

// Watch for route changes to reload data when retreat ID changes
watch(retreatId, () => {
  if (retreatId.value) {
    loadData()
  }
})

// Watch for retreat changes in the store and navigate to new retreat
watch(() => retreatStore.selectedRetreatId, (newId, oldId) => {
  if (newId && newId !== oldId && newId !== retreatId.value) {
    router.push({ name: 'role-management', params: { id: newId } })
  }
})
</script>
