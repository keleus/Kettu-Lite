import { useState } from 'react'
import { Add01Icon, ArrowUp01Icon, ArrowDown01Icon, Delete02Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { Button } from '@renderer/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@renderer/components/ui/dialog'
import { Input } from '@renderer/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@renderer/components/ui/select'
import { Glyph } from '@renderer/features/shell/glyph'
import {
  DEFAULT_STATUS_GROUPS,
  SESSION_STATES,
  type SessionState,
  type StatusGroup,
} from '@renderer/stores/sidebar-display'
import { useViewStore } from '@renderer/stores/view'
import { statusGroupName } from './status-group-name'

export function StatusGroupEditor() {
  const open = useViewStore((s) => s.sidebarStatusEditorOpen)
  return open ? <GroupForm /> : null
}

function GroupForm() {
  const { t } = useTranslation('sidebar')
  const { t: common } = useTranslation('common')
  const [groups, setGroups] = useState(() => useViewStore.getState().sidebarStatusGroups)
  const names = groups.map((group) => statusGroupName(group, t).trim())
  const error =
    names.includes('') || new Set(names).size !== groups.length
      ? t('view.editor.unique')
      : groups.some((group) => !group.states.length)
        ? t('view.editor.empty')
        : null
  const close = () => useViewStore.setState({ sidebarStatusEditorOpen: false })
  const save = () =>
    useViewStore.setState({
      sidebarStatusGroups: groups.map((group) => ({ ...group, name: group.name?.trim() })),
      sidebarStatusEditorOpen: false,
    })

  const move = (index: number, delta: number) => {
    const next = [...groups]
    next.splice(index + delta, 0, ...next.splice(index, 1))
    setGroups(next)
  }
  const add = () => {
    const id = SESSION_STATES.map((_, i) => `group-${i + 1}`).find(
      (key) => !groups.some((group) => group.id === key),
    )!
    setGroups([...groups, { id, name: '', states: [] }])
  }
  const remove = (group: StatusGroup) => {
    const rest = groups.filter((item) => item !== group)
    const fallback = rest.find((item) => item.states.includes('other')) ?? rest.at(-1)!
    setGroups(
      rest.map((item) =>
        item === fallback ? { ...item, states: [...item.states, ...group.states] } : item,
      ),
    )
  }
  const assign = (state: SessionState, id: string) => {
    setGroups(
      groups.map((group) => {
        const states = group.states.filter((key) => key !== state)
        if (group.id === id) states.push(state)
        return { ...group, states }
      }),
    )
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <DialogContent size="form">
        <DialogHeader>
          <DialogTitle>{t('view.editor.title')}</DialogTitle>
          <DialogDescription>{t('view.editor.description')}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between">
            <span className="font-medium">{t('view.editor.order')}</span>
            <Button
              variant="ghost"
              size="sm"
              onClick={add}
              disabled={groups.length === SESSION_STATES.length}
            >
              <Glyph icon={Add01Icon} size={14} />
              {t('view.editor.add')}
            </Button>
          </div>
          {groups.map((group, index) => {
            const label = t('view.editor.name', { index: index + 1 })
            return (
              <div key={group.id} className="flex items-center gap-1">
                <span className="w-5 shrink-0 text-center text-(--muted) tabular-nums">
                  {index + 1}
                </span>
                <Input
                  value={statusGroupName(group, t)}
                  aria-label={label}
                  placeholder={label}
                  onChange={(event) =>
                    setGroups(
                      groups.map((item) =>
                        item === group ? { ...item, name: event.target.value } : item,
                      ),
                    )
                  }
                />
                {([-1, 1] as const).map((delta) => {
                  const action = t(delta === -1 ? 'view.editor.up' : 'view.editor.down', {
                    name: names[index] || label,
                  })
                  return (
                    <Button
                      key={delta}
                      variant="ghost"
                      size="icon-sm"
                      title={action}
                      aria-label={action}
                      disabled={!groups[index + delta]}
                      onClick={() => move(index, delta)}
                    >
                      <Glyph icon={delta === -1 ? ArrowUp01Icon : ArrowDown01Icon} size={14} />
                    </Button>
                  )
                })}
                <Button
                  variant="ghost"
                  size="icon-sm"
                  disabled={groups.length === 1}
                  title={t('view.editor.remove', { name: names[index] || label })}
                  aria-label={t('view.editor.remove', { name: names[index] || label })}
                  onClick={() => remove(group)}
                >
                  <Glyph icon={Delete02Icon} size={14} />
                </Button>
              </div>
            )
          })}
        </div>
        <div className="flex flex-col gap-2 border-t pt-3">
          <span className="font-medium">{t('view.editor.assignment')}</span>
          {SESSION_STATES.map((state) => {
            const label = t(`view.states.${state}`)
            const current = groups.find((group) => group.states.includes(state))!
            return (
              <div key={state} className="flex items-center justify-between gap-2">
                <span>{label}</span>
                <Select
                  value={current.id}
                  onValueChange={(value) => {
                    if (value) assign(state, value)
                  }}
                >
                  <SelectTrigger size="sm" aria-label={label} className="w-1/2 min-w-0">
                    <SelectValue className="min-w-0">
                      <span className="truncate">
                        {statusGroupName(current, t) ||
                          t('view.editor.name', { index: groups.indexOf(current) + 1 })}
                      </span>
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {groups.map((group, i) => (
                      <SelectItem key={group.id} value={group.id}>
                        <span className="max-w-60 truncate">
                          {names[i] || t('view.editor.name', { index: i + 1 })}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )
          })}
        </div>
        {error && (
          <div role="alert" className="text-small text-danger">
            {error}
          </div>
        )}
        <DialogFooter>
          <Button
            variant="ghost"
            size="md"
            className="mr-auto"
            onClick={() => setGroups(DEFAULT_STATUS_GROUPS)}
          >
            {t('view.editor.reset')}
          </Button>
          <Button variant="outline" size="md" onClick={close}>
            {common('actions.cancel')}
          </Button>
          <Button size="md" disabled={!!error} onClick={save}>
            {t('view.editor.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
