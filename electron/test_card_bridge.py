import contextlib
import io
import json
import os
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import card_bridge


class CardProtocolV2Tests(unittest.TestCase):
    def setUp(self):
        self.credential = bytes(range(32))
        self.challenge = bytes([0, 0, 0, 7]) + bytes(range(32, 64))

    def test_verify_proof_matches_cross_language_vector(self):
        proof = card_bridge.authentication_tag(
            self.credential, "secure-v2", "verify", self.challenge
        )
        self.assertEqual(
            proof.hex(),
            "63962c8fa128e7cb5c5371e3246f569c5b37327edad2f118718e79c025261376",
        )

    def test_sign_proof_binds_digest(self):
        digest = bytes(range(64, 96))
        proof = card_bridge.authentication_tag(
            self.credential, "secure-v2", "sign", self.challenge, digest
        )
        self.assertEqual(
            proof.hex(),
            "f2de2b7027bdc49af062798f5c5b4df7382e68d8b4f9a01a47e9ac62a04d5885",
        )
        changed = digest[:-1] + bytes([digest[-1] ^ 1])
        self.assertNotEqual(
            proof,
            card_bridge.authentication_tag(
                self.credential, "secure-v2", "sign", self.challenge, changed
            ),
        )

    def test_change_proof_binds_new_credential(self):
        new_credential = bytes(range(96, 128))
        proof = card_bridge.authentication_tag(
            self.credential, "secure-v2", "change-password", self.challenge, new_credential
        )
        self.assertEqual(
            proof.hex(),
            "7e324844455c61d09c60623284f96a81cedb9e21e1fb2011b3c7f7c337ec1073",
        )

    def test_new_challenge_cannot_reuse_old_proof(self):
        digest = bytes(range(64, 96))
        first = card_bridge.authentication_tag(
            self.credential, "secure-v2", "sign", self.challenge, digest
        )
        next_challenge = bytes([0, 0, 0, 8]) + self.challenge[4:]
        second = card_bridge.authentication_tag(
            self.credential, "secure-v2", "sign", next_challenge, digest
        )
        self.assertNotEqual(first, second)

    def test_chain_profiles_are_cryptographically_separated(self):
        digest = bytes(range(64, 96))
        ipi = card_bridge.authentication_tag(
            self.credential, "secure-v2", "sign", self.challenge, digest
        )
        ethereum = card_bridge.authentication_tag(
            self.credential, "ethereum-mainnet-v1", "sign", self.challenge, digest
        )
        bitcoin = card_bridge.authentication_tag(
            self.credential, "bitcoin-mainnet-v1", "sign", self.challenge, digest
        )
        self.assertEqual(len({bytes(ipi), bytes(ethereum), bytes(bitcoin)}), 3)


class CardProtocolV3RecoveryTests(unittest.TestCase):
    def setUp(self):
        self.recovery_credential = bytes(range(32))
        self.challenge = bytes([0, 0, 0, 7]) + bytes(range(32, 64))
        self.new_credential = bytes(range(96, 128))

    def test_recovery_proof_binds_new_credential_and_profile(self):
        proofs = {
            profile: card_bridge.authentication_tag(
                self.recovery_credential, profile, "recover", self.challenge, self.new_credential
            ).hex()
            for profile in ("secure-v3", "ethereum-mainnet-v2", "bitcoin-mainnet-v2")
        }
        self.assertEqual(proofs, {
            "secure-v3": "ea12aa9ef480774dc17663c8a54692400720040c5e16b0714c8b9509e3c73032",
            "ethereum-mainnet-v2": "31cb0fe30b5a9a828a0365438e4a2da6d9407ff949a9f2ed611a2b65443a64ba",
            "bitcoin-mainnet-v2": "00ed32d360daec09096e0bae24130fe7da994f81bd4eb205eaffd155f7d1e773",
        })
        changed = self.new_credential[:-1] + bytes([self.new_credential[-1] ^ 1])
        self.assertNotEqual(
            proofs["secure-v3"],
            card_bridge.authentication_tag(
                self.recovery_credential, "secure-v3", "recover", self.challenge, changed
            ).hex(),
        )

    def test_v3_metadata_exposes_independent_ten_attempt_counters(self):
        info = bytes([3, 2, 0, 10, *range(16), 0, 0, 0, 9, 7, 10])

        class Connection:
            def transmit(self, _apdu):
                return list(info), 0x90, 0x00

        metadata = card_bridge.secure_info(Connection())
        self.assertEqual(metadata["profile"], "secure-v3")
        self.assertEqual(metadata["triesRemaining"], 0)
        self.assertEqual(metadata["retryLimit"], 10)
        self.assertEqual(metadata["recoveryTriesRemaining"], 7)
        self.assertEqual(metadata["recoveryRetryLimit"], 10)
        self.assertTrue(metadata["recoverySupported"])

    def test_v2_metadata_never_claims_recovery_support(self):
        info = bytes([2, 1, 5, 5, *range(16), 0, 0, 0, 1])

        class Connection:
            def transmit(self, _apdu):
                return list(info), 0x90, 0x00

        metadata = card_bridge.secure_info(Connection())
        self.assertFalse(metadata["recoverySupported"])
        self.assertIsNone(metadata["recoveryTriesRemaining"])


class CardPresenceTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ))
        os.environ.pop("IPI_WALLET_READER", None)

    class Connection:
        def __init__(self, atr=None):
            self.atr = atr or [0x3B, 0x00]
            self.connected = False
            self.disconnected = False

        def connect(self):
            self.connected = True

        def getATR(self):
            return self.atr

        def disconnect(self):
            self.disconnected = True

    class Reader:
        def __init__(self, connection, name="Test reader 00 00"):
            self.connection = connection
            self.name = name

        def createConnection(self):
            return self.connection

        def __str__(self):
            return self.name

    def test_unprovisioned_card_is_still_detected(self):
        connection = self.Connection()
        result = card_bridge.detect_card([self.Reader(connection)])
        self.assertTrue(result["connected"])
        self.assertEqual(result["reader"], "Test reader 00 00")
        self.assertEqual(result["atr"], "3b00")
        self.assertTrue(connection.connected)
        self.assertTrue(connection.disconnected)

    def test_automatic_selection_rejects_duplicate_names_before_connecting(self):
        readers = [self.Reader(self.Connection()), self.Reader(self.Connection())]
        with patch.object(card_bridge, "readers", return_value=readers):
            for check in (card_bridge.detect_card, card_bridge.connect):
                with self.assertRaisesRegex(RuntimeError, "Duplicate"):
                    check()
        self.assertFalse(any(reader.connection.connected for reader in readers))

    def test_changed_interface_stops_before_select_without_fallback(self):
        for second in ([0x3B, 0x01], OSError("Reader disappeared")):
            first, other = self.Connection(), self.Connection()
            first.getATR = Mock(side_effect=[[0x3B, 0x00], second])
            first.transmit = other.transmit = Mock(return_value=([], 0x90, 0))
            available = [self.Reader(first), self.Reader(other, "Other")]
            with patch.object(card_bridge, "readers", return_value=available):
                with self.assertRaises(card_bridge.InterfaceChanged):
                    card_bridge.connect("secure")
            first.transmit.assert_not_called()
            self.assertTrue(first.disconnected)

    def test_presence_requires_a_reader(self):
        with self.assertRaisesRegex(RuntimeError, "No PC/SC reader"):
            card_bridge.detect_card([])

    def test_contactless_interface_is_preferred(self):
        contact = self.Reader(
            self.Connection(bytes.fromhex("3BF81300008131FE454A434F5076323431B7"))
        )
        contactless = self.Reader(
            self.Connection(bytes.fromhex("3B8A800150564A434F503453494471")), "Test reader 00 01"
        )
        present, _attempts = card_bridge.present_interfaces([contact, contactless])
        self.assertTrue(card_bridge.is_contactless_atr(present[0][1]))

    def test_exact_slot_is_selected_before_presence_or_profile_probes(self):
        for reverse in (False, True):
            contact = self.Reader(self.Connection())
            nfc = self.Reader(self.Connection(bytes.fromhex("3b8a8001")), "Test reader 00 01")
            available = [nfc, contact] if reverse else [contact, nfc]
            contact.connection.transmit = Mock(return_value=([], 0x90, 0))
            os.environ["IPI_WALLET_READER"] = str(contact)
            with patch.object(card_bridge, "readers", return_value=available):
                self.assertEqual(card_bridge.detect_card()["reader"], str(contact))
                for profile in card_bridge.PROFILE_SELECTORS.values():
                    connection, name, selected = card_bridge.connect(profile)
                    self.assertIs(connection, contact.connection)
                    self.assertEqual((name, selected), (str(contact), profile))
                    connection.disconnect()
            self.assertFalse(nfc.connection.connected)

    def test_invalid_missing_partial_and_duplicate_names_never_probe_or_echo(self):
        one = self.Reader(self.Connection())
        two = self.Reader(self.Connection())
        for name in ("", " ", "Test reader", str(one).lower(), str(one) + "\n", "Unavailable", str(one)):
            os.environ["IPI_WALLET_READER"] = name
            with patch.object(card_bridge, "readers", return_value=[one, two]):
                for check in (card_bridge.detect_card, card_bridge.connect):
                    with self.assertRaises(RuntimeError) as error:
                        check()
                    if name.strip():
                        self.assertNotIn(name, str(error.exception))
            self.assertFalse(one.connection.connected or two.connection.connected)

    def test_selected_slot_failure_never_falls_back_to_another_card(self):
        contact = self.Reader(self.Connection())
        other = self.Reader(self.Connection(), "Other reader")
        os.environ["IPI_WALLET_READER"] = str(contact)
        with patch.object(card_bridge, "readers", return_value=[other, contact]):
            contact.connection.connect = Mock(side_effect=OSError("Locked " + str(contact)))
            for check in (card_bridge.detect_card, card_bridge.connect):
                with self.assertRaises(RuntimeError) as error:
                    check()
                self.assertNotIn(str(contact), str(error.exception))
            contact.connection.connect = Mock()
            contact.connection.transmit = Mock(side_effect=OSError("Lost " + str(contact)))
            with self.assertRaises(RuntimeError) as error:
                card_bridge.connect("secure")
            self.assertNotIn(str(contact), str(error.exception))
            self.assertFalse(other.connection.connected)

    def test_watcher_excludes_other_slots_and_rechecks_after_hotplug(self):
        name = "Test reader 00 00"
        os.environ["IPI_WALLET_READER"] = name
        selected, other = SimpleNamespace(reader=name), SimpleNamespace(reader="Test reader 00 01")

        def watch(discovery):
            output = io.StringIO()
            stop = card_bridge.threading.Event()
            with patch.object(card_bridge.sys, "argv", ["card_bridge.py", "watch"]), \
                    patch.object(card_bridge, "readers", side_effect=discovery), \
                    patch.object(card_bridge, "CardMonitor") as monitor, \
                    patch.object(card_bridge.threading, "Event", return_value=stop), \
                    patch.object(stop, "wait", return_value=True), \
                    patch.object(card_bridge.signal, "signal"), contextlib.redirect_stdout(output):
                monitor.return_value.addObserver.side_effect = lambda obs: obs.update(
                    None, ([other, selected], [selected, other]))
                card_bridge.main()
                return [json.loads(line) for line in output.getvalue().splitlines()], stop.is_set()

        available = [name, other.reader]
        events, stopped = watch([available, available])
        self.assertFalse(stopped)
        self.assertEqual(events, [{"event": "inserted", "reader": name},
                                  {"event": "removed", "reader": name}, {"event": "watching"}])
        for unavailable in ([], [name, name]):
            with self.assertRaises(RuntimeError):
                watch([unavailable])
            events, stopped = watch([available, unavailable])
            self.assertTrue(stopped)
            self.assertEqual(events, [])


if __name__ == "__main__":
    unittest.main()
