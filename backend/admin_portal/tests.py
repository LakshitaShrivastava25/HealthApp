from django.core.files.base import ContentFile
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from accounts.models import Account
from documents.models import Document
from family.models import Profile
from insurance.models import InsurancePolicy

from .models import AuditLog

ADMIN_PHONE = '+918962900701'


def _client(account):
    api = APIClient()
    api.force_authenticate(user=account)
    return api


@override_settings(ADMIN_PHONE_NUMBERS=[ADMIN_PHONE])
class PatientRecordsTests(TestCase):
    """
    /api/admin/patients/{id}/documents/ and .../insurance/ — what one patient
    has uploaded, read from the patient's own page in the Admin Portal rather
    than from the platform-wide review queues those replaced.
    """

    def setUp(self):
        self.admin = Account.objects.create_user(ADMIN_PHONE, role=Account.Role.ADMIN)

        self.owner = Account.objects.create_user('+919100000201')
        self.profile = Profile.objects.create(account=self.owner, full_name='Asha', relation='self')

        self.document = Document.objects.create(
            profile=self.profile, title='Blood report', category='report',
            status=Document.Status.NEEDS_REVIEW, structured_data={'hospital': 'Apollo'},
        )
        self.document.file.save('blood.pdf', ContentFile(b'%PDF-1.4 test'), save=True)

        self.policy = InsurancePolicy.objects.create(
            profile=self.profile, insurer='Star Health', policy_number='SH-123',
            status=InsurancePolicy.Status.NEEDS_REVIEW,
        )

        # A second patient, to prove one patient's page never shows another's.
        other_account = Account.objects.create_user('+919100000202')
        self.other_profile = Profile.objects.create(
            account=other_account, full_name='Bina', relation='self'
        )
        Document.objects.create(
            profile=self.other_profile, title='Someone else’s scan', category='scan',
            status=Document.Status.NEEDS_REVIEW,
        )

    def test_a_patients_documents_and_policies_are_listed(self):
        api = _client(self.admin)

        documents = api.get(f'/api/admin/patients/{self.profile.id}/documents/')
        self.assertEqual(documents.status_code, 200, documents.content)
        self.assertEqual([d['title'] for d in documents.data], ['Blood report'])
        self.assertTrue(documents.data[0]['file'], 'the original must be openable')

        policies = api.get(f'/api/admin/patients/{self.profile.id}/insurance/')
        self.assertEqual(policies.status_code, 200, policies.content)
        self.assertEqual([p['policy_number'] for p in policies.data], ['SH-123'])

    def test_one_patients_page_never_shows_anothers_records(self):
        api = _client(self.admin)
        response = api.get(f'/api/admin/patients/{self.other_profile.id}/documents/')
        titles = [d['title'] for d in response.data]
        self.assertNotIn('Blood report', titles)

    def test_a_verified_copy_is_not_listed_as_a_second_upload(self):
        Document.objects.create(
            profile=self.profile, title='Blood report (copy)', category='report',
            status=Document.Status.PROCESSED, duplicate_of=self.document,
        )
        response = _client(self.admin).get(f'/api/admin/patients/{self.profile.id}/documents/')
        self.assertEqual([d['title'] for d in response.data], ['Blood report'])

    def test_reading_a_patients_records_is_audited(self):
        api = _client(self.admin)
        api.get(f'/api/admin/patients/{self.profile.id}/documents/')
        api.get(f'/api/admin/patients/{self.profile.id}/insurance/')

        actions = list(AuditLog.objects.values_list('action', 'target_type'))
        self.assertIn(('view_patient_documents', 'patient_profile'), actions)
        self.assertIn(('view_patient_insurance', 'patient_profile'), actions)

    def test_a_patient_cannot_read_the_admin_endpoints(self):
        response = _client(self.owner).get(f'/api/admin/patients/{self.profile.id}/documents/')
        self.assertEqual(response.status_code, 403)

    def test_an_admin_whose_number_is_not_allow_listed_is_refused(self):
        stranger = Account.objects.create_user('+919100000299', role=Account.Role.ADMIN)
        response = _client(stranger).get(f'/api/admin/patients/{self.profile.id}/documents/')
        self.assertEqual(response.status_code, 403)

    def test_approving_from_the_patient_page_still_works(self):
        """
        The review queues are gone, but their endpoints are what the patient
        page now calls — correcting the extraction and marking it processed.
        """
        api = _client(self.admin)

        document = api.patch(
            f'/api/admin/documents/{self.document.id}/',
            {'structured_data': {'hospital': 'Apollo Chennai'}}, format='json',
        )
        self.assertEqual(document.status_code, 200, document.content)
        self.document.refresh_from_db()
        self.assertEqual(self.document.status, Document.Status.PROCESSED)
        self.assertEqual(self.document.structured_data['hospital'], 'Apollo Chennai')

        policy = api.patch(
            f'/api/admin/insurance-policies/{self.policy.id}/',
            {'insurer': 'Star Health Ltd', 'policy_number': 'SH-123'}, format='json',
        )
        self.assertEqual(policy.status_code, 200, policy.content)
        self.policy.refresh_from_db()
        self.assertEqual(self.policy.status, InsurancePolicy.Status.VALIDATED)
        self.assertEqual(self.policy.insurer, 'Star Health Ltd')
