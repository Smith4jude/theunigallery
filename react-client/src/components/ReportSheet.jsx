import BottomSheet from './BottomSheet.jsx'
import ReportForm from './ReportForm.jsx'
import './ReportDialog.css'

export default function ReportSheet({ targetType = 'profile', targetId, onClose }) {
  return (
    <BottomSheet
      className="report-sheet"
      eyebrow="COMMUNITY SAFETY"
      onClose={onClose}
      title={`Report this ${targetType}`}
    >
      <ReportForm
        autoFocus={false}
        onClose={onClose}
        targetId={targetId}
        targetType={targetType}
      />
    </BottomSheet>
  )
}
