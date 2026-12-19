import { t } from '@/i18n'
import { Button, Input } from '@/components/ui/Controls'
import { Icon } from '@/components/ui/Icon'
import type { Choice, Actions } from '../hooks/useReplies'
import type { Prompt } from '../../../../shared/collaboration.js'
import c from '../live.module.css'

export function QuestionForm({ prompt, reply }: { prompt: Prompt; reply: Actions['reply'] }) {
  const { key, questions, values, state, busy, update, send } = reply(prompt)
  return (
    <div className={c.reply} key={key} data-question="">
      {questions.map(({ question, options, multiSelect }, i) => {
        const { selected, custom } = values[i]
        const change = (choice: Choice) => update({ values: values.map((v, j) => (i === j ? choice : v)) })
        return (
          <div key={i} role="group" aria-label={question}>
            <strong>{question}</strong> {multiSelect && <small>{t('allowMany')}</small>}
            <div className={c.choices}>
              {options?.map(({ label, description }) => {
                const checked = selected.includes(label)
                return (
                  <Button
                    size="compact"
                    key={label}
                    title={description}
                    disabled={busy}
                    aria-pressed={checked}
                    onClick={() =>
                      change({
                        selected: checked
                          ? selected.filter((v) => v !== label)
                          : multiSelect
                            ? [...selected, label]
                            : [label],
                        custom: multiSelect ? custom : '',
                      })
                    }
                  >
                    {checked && <Icon name="check" size={13} />}
                    {label}
                  </Button>
                )
              })}
            </div>
            <Input
              disabled={busy}
              maxLength={2048}
              aria-label={t('customAnswer')}
              placeholder={t('customAnswer')}
              value={custom ?? ''}
              onChange={(e) => change({ selected: multiSelect ? selected : [], custom: e.target.value })}
            />
          </div>
        )
      })}
      {state === 'error' && <p role="alert">{t('oldQuestion')}</p>}
      <Button
        variant="default"
        size="compact"
        disabled={busy || values.some((v) => !v.selected.length && !v.custom?.trim())}
        onClick={send}
      >
        {t(state === 'sent' ? 'sentAnswer' : 'sendAnswer')} <Icon name="arrow" size={14} />
      </Button>
    </div>
  )
}
