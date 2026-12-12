-- ============================================================================
-- GEMORIA WHOLESALE CATALOGUE — SUPABASE SCHEMA, RLS, TRIGGERS & STORAGE
-- Paste once into Supabase Dashboard -> SQL Editor -> Run
-- ============================================================================

-- 1. TABLES
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  business_name text not null default '',
  owner_name text not null default '',
  phone text not null default '',
  city text not null default '',
  role text not null default 'retailer' check (role in ('retailer', 'admin')),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'suspended')),
  rejection_reason text,
  license_path text,
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id)
);

create table if not exists public.categories (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null unique,
  sort_order int not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.items (
  id uuid primary key default gen_random_uuid(),
  category_id uuid not null references public.categories(id) on delete cascade,
  title text not null,
  description text not null default '',
  price_text text,
  image_key text not null,
  thumb_key text not null,
  sort_order int not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create index if not exists idx_items_category_sort on public.items(category_id, sort_order);
create index if not exists idx_categories_sort on public.categories(sort_order);

-- 2. HELPER FUNCTIONS (SECURITY DEFINER, STABLE)
create or replace function public.is_admin()
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin' and status = 'approved'
  );
$$;

create or replace function public.is_approved()
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and status = 'approved'
  );
$$;

-- 3. SIGN-UP TRIGGER (Always forces role='retailer', status='pending')
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (
    id, email, business_name, owner_name, phone, city, role, status
  ) values (
    new.id,
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data->>'business_name', ''),
    coalesce(new.raw_user_meta_data->>'owner_name', ''),
    coalesce(new.raw_user_meta_data->>'phone', ''),
    coalesce(new.raw_user_meta_data->>'city', ''),
    'retailer',
    'pending'
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- 4. PREVENT NON-ADMINS FROM ESCALATING ROLE, STATUS OR REVIEW FIELDS
create or replace function public.protect_profile_fields()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if current_user in ('postgres', 'supabase_admin')
     or coalesce(auth.role(), '') = 'service_role' then
    return new;
  end if;

  if not public.is_admin() then
    new.role := old.role;
    new.status := old.status;
    new.rejection_reason := old.rejection_reason;
    new.reviewed_at := old.reviewed_at;
    new.reviewed_by := old.reviewed_by;
    new.email := old.email;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_protect_profile_fields on public.profiles;
create trigger trg_protect_profile_fields
  before update on public.profiles
  for each row execute function public.protect_profile_fields();

-- 5. ENABLE ROW LEVEL SECURITY
alter table public.profiles enable row level security;
alter table public.categories enable row level security;
alter table public.items enable row level security;

-- PROFILES POLICIES
drop policy if exists "profiles_select_own_or_admin" on public.profiles;
create policy "profiles_select_own_or_admin"
  on public.profiles for select
  using (auth.uid() = id or public.is_admin());

drop policy if exists "profiles_update_own_or_admin" on public.profiles;
create policy "profiles_update_own_or_admin"
  on public.profiles for update
  using (auth.uid() = id or public.is_admin())
  with check (auth.uid() = id or public.is_admin());

-- CATEGORIES POLICIES
drop policy if exists "categories_select_approved_or_admin" on public.categories;
create policy "categories_select_approved_or_admin"
  on public.categories for select
  using (
    public.is_admin() or (public.is_approved() and is_active = true)
  );

drop policy if exists "categories_insert_admin" on public.categories;
create policy "categories_insert_admin"
  on public.categories for insert
  with check (public.is_admin());

drop policy if exists "categories_update_admin" on public.categories;
create policy "categories_update_admin"
  on public.categories for update
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "categories_delete_admin" on public.categories;
create policy "categories_delete_admin"
  on public.categories for delete
  using (public.is_admin());

-- ITEMS POLICIES
drop policy if exists "items_select_approved_or_admin" on public.items;
create policy "items_select_approved_or_admin"
  on public.items for select
  using (
    public.is_admin() or (public.is_approved() and is_active = true)
  );

drop policy if exists "items_insert_admin" on public.items;
create policy "items_insert_admin"
  on public.items for insert
  with check (public.is_admin());

drop policy if exists "items_update_admin" on public.items;
create policy "items_update_admin"
  on public.items for update
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "items_delete_admin" on public.items;
create policy "items_delete_admin"
  on public.items for delete
  using (public.is_admin());

-- 6. PRIVATE STORAGE BUCKET FOR LICENSES
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'licenses',
  'licenses',
  false,
  5242880,
  array['application/pdf', 'image/jpeg', 'image/png']
)
on conflict (id) do update set
  public = false,
  file_size_limit = 5242880,
  allowed_mime_types = array['application/pdf', 'image/jpeg', 'image/png'];

drop policy if exists "licenses_upload_own" on storage.objects;
create policy "licenses_upload_own"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'licenses'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "licenses_read_admin" on storage.objects;
create policy "licenses_read_admin"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'licenses'
    and public.is_admin()
  );

drop policy if exists "licenses_delete_admin" on storage.objects;
create policy "licenses_delete_admin"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'licenses'
    and public.is_admin()
  );

-- 7. SEED DEFAULT CATEGORIES (Optional — safe to re-run)
insert into public.categories (name, slug, sort_order, is_active) values
  ('Rings', 'rings', 1, true),
  ('Necklaces', 'necklaces', 2, true),
  ('Earrings', 'earrings', 3, true),
  ('Bracelets', 'bracelets', 4, true)
on conflict (slug) do nothing;

-- ============================================================================
-- MANUAL FIRST-ADMIN PROMOTION SNIPPET
-- Run after registering your own account in Authentication -> Users:
-- update public.profiles set role = 'admin', status = 'approved' where id = '<my-user-id>';
-- ============================================================================
