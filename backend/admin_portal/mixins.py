from .models import AuditLog


class AuditLogMixin:
    """Mix into any staff-facing ViewSet — logs every write with who/what/when."""
    audit_target_type = 'unknown'

    def _log(self, request, action, obj, detail=None):
        """
        detail carries anything the action itself needs explaining by —
        the reason typed when an upload is taken down, for instance. The
        who/what/when is enough for most actions and detail stays empty.
        """
        AuditLog.objects.create(
            staff=request.user,
            action=action,
            target_type=self.audit_target_type,
            target_id=str(getattr(obj, 'pk', '')),
            detail=detail or {},
        )

    def perform_update(self, serializer):
        instance = serializer.save()
        self._log(self.request, 'update', instance)

    def perform_destroy(self, instance):
        self._log(self.request, 'delete', instance)
        instance.delete()
