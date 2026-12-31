import api from '@/lib/httpClient'

export interface Location { id: string; name: string; description: string; nodeIds: string[] }

export const listLocations = async () => (await api.get<Location[]>('/admin/locations')).data
