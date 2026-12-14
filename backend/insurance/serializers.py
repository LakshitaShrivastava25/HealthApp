from rest_framework import serializers

from documents.validators import FileKindField, validate_upload

from .models import (
    ClaimEstimate, InsuranceChatMessage, InsurancePolicy,
    PolicyExclusion, PolicySubLimit, PolicyWaitingPeriod,
)


class PolicyExclusionSerializer(serializers.ModelSerializer):
    class Meta:
        model = PolicyExclusion
        fields = ['id', 'description']


class PolicyWaitingPeriodSerializer(serializers.ModelSerializer):
    waiting_until = serializers.ReadOnlyField()

    class Meta:
        model = PolicyWaitingPeriod
        fields = ['id', 'condition', 'months', 'waiting_until']


class PolicySubLimitSerializer(serializers.ModelSerializer):
    class Meta:
        model = PolicySubLimit
        fields = ['id', 'category', 'limit_text']


class InsurancePolicySerializer(serializers.ModelSerializer):
    file_type = FileKindField(source='file')
    exclusions = PolicyExclusionSerializer(many=True, read_only=True)
    waiting_periods = PolicyWaitingPeriodSerializer(many=True, read_only=True)
    sub_limits = PolicySubLimitSerializer(many=True, read_only=True)

    class Meta:
        model = InsurancePolicy
        fields = [
            'id', 'profile', 'file', 'file_type', 'status', 'insurer', 'policy_number', 'plan_name',
            'policy_type', 'sum_insured', 'premium_amount', 'premium_due_date',
            'coverage_start', 'coverage_end',
            'room_rent_limit', 'co_payment_percent', 'structured_data',
            'exclusions', 'waiting_periods', 'sub_limits', 'uploaded_at',
            'removed_at', 'removal_reason',
        ]
        # removed_*: only an admin sets these, through the Admin Portal.
        read_only_fields = [
            'id', 'status', 'structured_data', 'uploaded_at', 'removed_at', 'removal_reason',
        ]
        # PDFs and photos only, checked by content (documents/validators.py).
        extra_kwargs = {'file': {'validators': [validate_upload]}}


class ClaimEstimateSerializer(serializers.ModelSerializer):
    class Meta:
        model = ClaimEstimate
        fields = [
            'id', 'policy', 'claim_category', 'estimated_bill', 'eligible',
            'estimated_insurer_share', 'estimated_out_of_pocket',
            'reasoning_summary', 'created_at',
        ]
        read_only_fields = fields


class ClaimEstimateRequestSerializer(serializers.Serializer):
    claim_category = serializers.CharField(max_length=150)
    estimated_bill = serializers.DecimalField(max_digits=12, decimal_places=2)


class InsuranceChatMessageSerializer(serializers.ModelSerializer):
    class Meta:
        model = InsuranceChatMessage
        fields = ['id', 'policy', 'role', 'content', 'created_at']
        read_only_fields = ['id', 'created_at']


class AskInsuranceQuestionSerializer(serializers.Serializer):
    # Every question is a paid AI call; a chat question has no business
    # being an essay.
    question = serializers.CharField(max_length=1000)
