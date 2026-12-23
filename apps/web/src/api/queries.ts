import { useQuery } from '@tanstack/react-query';
import { api } from './client';

export const useProviders = () => useQuery({ queryKey: ['providers'], queryFn: api.providers });
export const useMods = () => useQuery({ queryKey: ['mods'], queryFn: api.mods });
