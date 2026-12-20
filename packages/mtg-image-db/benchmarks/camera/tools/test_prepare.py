"""python -m unittest test_prepare (from this folder, with opencv-python-headless installed)."""
import unittest

import cv2
import numpy as np

from prepare import CARD_H, CARD_W, crop_card

RED, BLUE = (0, 0, 255), (255, 0, 0)


def synthetic_frame(card_quad, sleeve_quad=None, table=(90, 90, 90)):
    """A 640x640 frame holding a card whose top edge runs card_quad[0] -> card_quad[1]."""
    frame = np.full((640, 640, 3), table, np.uint8)
    if sleeve_quad is not None:
        cv2.fillConvexPoly(frame, np.int32(sleeve_quad), (25, 25, 25))
    # Draw the card upright on its own canvas (black border, blue face, red band at the top), then warp it in.
    card = np.zeros((CARD_H, CARD_W, 3), np.uint8)
    card[24:-24, 24:-24] = BLUE
    card[24:120, 24:-24] = RED
    src = np.float32([[0, 0], [CARD_W, 0], [CARD_W, CARD_H], [0, CARD_H]])
    m = cv2.getPerspectiveTransform(src, np.float32(card_quad))
    warped = cv2.warpPerspective(card, m, (640, 640))
    mask = cv2.warpPerspective(np.full((CARD_H, CARD_W), 255, np.uint8), m, (640, 640))
    frame[mask > 127] = warped[mask > 127]
    return frame


def mean_color(img):
    return img.reshape(-1, 3).mean(0)


class CropCardTest(unittest.TestCase):
    def assert_upright_card(self, crop):
        self.assertEqual(crop.shape, (CARD_H, CARD_W, 3))
        self.assertGreater(mean_color(crop[60:100, 100:-100])[2], 200, "red band at the top")
        self.assertGreater(mean_color(crop[-200:-100, 100:-100])[0], 200, "blue face at the bottom")

    def test_upright_card_with_no_turns(self):
        quad = [[200, 150], [420, 150], [420, 480], [200, 480]]
        self.assert_upright_card(crop_card(synthetic_frame(quad), quad, 0))

    def test_reviewer_rotation_picks_the_top_edge(self):
        # Card lies sideways, its top facing right. The candidate quad starts at the frame's top-left
        # (the card's bottom-left), so the reviewer saw the card's top on the right and rotated 270 clockwise.
        card = [[500, 200], [500, 420], [170, 420], [170, 200]]
        quad = [card[3], card[0], card[1], card[2]]
        self.assert_upright_card(crop_card(synthetic_frame(card), quad, 3))
