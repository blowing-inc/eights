import WritingForm, { forgetWriting } from '../components/WritingForm.jsx'

export { forgetWriting }

/**
 * Brackets wrapper around WritingForm that keeps Brackets layout classes and
 * per-round localStorage draft persistence.
 */
export default function Writing({ id, ...props }) {
  return <WritingForm
    draftKey={id}
    panelClassName="bk-panel bk-writing"
    fieldClassName="bk-field"
    rowClassName="bk-row"
    noteClassName="bk-note"
    buttonClassName="bk-button"
    {...props}
  />
}
